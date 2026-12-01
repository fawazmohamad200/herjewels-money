'use client';
import { useState, useEffect, useMemo } from 'react';
import { supabase } from '../lib/supabaseClient';
import './globals.css';

const PIN = '1472';

function money(n) {
  n = Number(n) || 0;
  const neg = n < 0;
  const v = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return (neg ? '-$' : '$') + v;
}
// Packaging cost per shipped order, by date: the latest rate whose start date is on or before the order's date.
// Before any rate is set (or if the table doesn't exist yet) it is $1, exactly like before.
function rateOn(rates, dateStr) {
  let r = 1;
  (rates || []).forEach(x => { if (x.effective_from <= (dateStr || '9999-12-31')) r = Number(x.cost); });
  return r;
}
// Date helpers in the browser's own (Beirut) time, for the quick date buttons.
function localDate(daysAgo) {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  return d.toLocaleDateString('en-CA'); // YYYY-MM-DD
}
function todayStr() {
  return new Date().toISOString().slice(0, 10);
}

export default function Home() {
  const [unlocked, setUnlocked] = useState(false);
  const [pinInput, setPinInput] = useState('');
  const [pinErr, setPinErr] = useState('');
  const [tab, setTab] = useState('dashboard');
  const [loading, setLoading] = useState(true);
  const [dbError, setDbError] = useState('');

  const [products, setProducts] = useState([]);
  const [weeks, setWeeks] = useState([]); // each: {...week, items:[{product_id, qty_cod, qty_paid, unit_price, unit_cost}]}
  const [legacy, setLegacy] = useState([]);
  const [ads, setAds] = useState([]);
  const [orders, setOrders] = useState([]); // individual real orders, for the Performance report
  const [funds, setFunds] = useState([]); // packaging/capital/employee/other ledger entries
  const [settings, setSettings] = useState({ bank: 0 });
  const [pkgRates, setPkgRates] = useState([]); // packaging cost per order, with the date it starts
  // Whish Pay orders already paid in Shopify that are NOT saved in any week yet (shown separately on the Dashboard)
  const [whish, setWhish] = useState({ orders: [], loading: false, err: '' });

  useEffect(() => {
    if (unlocked) loadAll();
  }, [unlocked]);

  async function loadAll() {
    setLoading(true);
    setDbError('');
    try {
      const [{ data: prod, error: e1 }, { data: wk, error: e2 }, { data: items, error: e3 },
             { data: lg, error: e4 }, { data: adRows, error: e5 }, { data: st, error: e6 },
             { data: ordRows, error: e7 }, { data: fundRows, error: e8 }] =
        await Promise.all([
          supabase.from('products').select('*').order('name'),
          supabase.from('weeks').select('*').order('week_date', { ascending: false }),
          supabase.from('week_items').select('*'),
          supabase.from('legacy_batches').select('*'),
          supabase.from('ads').select('*').order('ad_date', { ascending: false }),
          supabase.from('settings').select('*').eq('id', 1).single(),
          supabase.from('orders').select('*').order('placed_at', { ascending: false }),
          supabase.from('fund_entries').select('*').order('entry_date', { ascending: false }),
        ]);
      if (e1 || e2 || e3 || e4 || e5 || e6 || e7 || e8) throw (e1 || e2 || e3 || e4 || e5 || e6 || e7 || e8);

      const weeksWithItems = (wk || []).map(w => ({
        ...w,
        items: (items || []).filter(i => i.week_id === w.id),
      }));

      setProducts(prod || []);
      setWeeks(weeksWithItems);
      setLegacy(lg || []);
      setAds(adRows || []);
      setOrders(ordRows || []);
      setFunds(fundRows || []);
      setSettings(st || { bank: 0 });
      // Separate and tolerant: if the packaging_rates table isn't created yet, the app keeps working at $1 per order.
      const { data: pr } = await supabase.from('packaging_rates').select('*').order('effective_from', { ascending: true });
      setPkgRates(pr || []);
    } catch (err) {
      console.error(err);
      setDbError('Could not reach the database. Check your internet connection, or the app may not be set up yet.');
    }
    setLoading(false);
  }

  async function loadWhish() {
    setWhish(w => ({ ...w, loading: true, err: '' }));
    try {
      // Look back to the day of the oldest order saved in Weeks - anything older was counted before this tracking existed.
      const dates = orders.map(o => o.placed_at).filter(Boolean);
      if (!dates.length) { setWhish({ orders: [], loading: false, err: '' }); return; }
      const from = dates.reduce((a, b) => (a < b ? a : b));
      const to = new Date(Date.now() + 86400000).toISOString().slice(0, 10); // tomorrow, so late-evening orders are never cut off
      const res = await fetch('/api/shopify-orders-range', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fromDate: from, toDate: to }),
      });
      const data = await res.json();
      if (data.error) { setWhish({ orders: [], loading: false, err: data.error }); return; }
      const saved = new Set(orders.map(o => o.order_name));
      const list = (data.orders || []).filter(o =>
        !o.cancelledAt &&
        ['paid', 'partially_refunded'].includes(o.financialStatus) &&
        (o.gateways || []).some(g => /whish/i.test(g)) &&
        !saved.has(o.name)
      ).map(o => {
        const gross = o.currentTotal != null ? o.currentTotal : o.total; // after any partial refund
        return { name: o.name, placedAt: o.placedAt, gross, net: gross * 0.98, shipped: o.fulfillmentStatus === 'fulfilled' };
      });
      setWhish({ orders: list, loading: false, err: '' });
    } catch (err) {
      setWhish({ orders: [], loading: false, err: err.message || 'Could not load Whish orders' });
    }
  }

  useEffect(() => {
    if (unlocked && !loading && tab === 'dashboard') loadWhish();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unlocked, loading, tab, orders, weeks]);

  function handleKey(k) {
    if (k === '⌫') { setPinInput(p => p.slice(0, -1)); setPinErr(''); return; }
    setPinInput(p => (p.length < 4 ? p + k : p));
  }

  useEffect(() => {
    if (pinInput.length !== 4) return;
    if (pinInput === PIN) {
      setUnlocked(true);
      setPinInput('');
      setPinErr('');
    } else {
      setPinErr('Wrong PIN. Try again.');
      setPinInput('');
    }
  }, [pinInput]);

  useEffect(() => {
    if (unlocked) return; // only listen while the PIN screen is showing
    function onKeyDown(e) {
      if (e.key >= '0' && e.key <= '9') { handleKey(e.key); return; }
      if (e.key === 'Backspace') { handleKey('⌫'); return; }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [unlocked]);

  const weekTotals = (w) => {
    let capCod = 0, capPaid = 0;
    (w.items || []).forEach(it => {
      capCod += (Number(it.qty_cod) || 0) * Number(it.unit_cost);
      capPaid += (Number(it.qty_paid) || 0) * Number(it.unit_cost);
    });
    const revCod = Number(w.revenue_cod) || 0;   // already net - what Topspeed actually pays you
    const revPaid = Number(w.revenue_paid) || 0; // already net - prepaid cash received
    const shippedOrders = (Number(w.delivered) || 0) + (Number(w.paid_orders) || 0);
    // Each saved order uses the packaging rate of the day it was PLACED; any shipped orders without a saved record use the week's date.
    const rows = orders.filter(o => o.week_id === w.id);
    const packaging = rows.reduce((s, o) => s + rateOn(pkgRates, o.placed_at), 0)
      + Math.max(0, shippedOrders - rows.length) * rateOn(pkgRates, w.week_date);
    return {
      revenue: revCod + revPaid, capital: capCod + capPaid, packaging,
      cashTopspeed: revCod, cashPaid: revPaid, cash: revCod + revPaid,
    };
  };

  // Dashboard is always ALL-TIME, no dates - this is your "what do I actually have right now" view.
  const totals = useMemo(() => {
    let topspeedCash = 0, capitalAccrued = 0, packagingAccrued = 0, deliveredTotal = 0, cancelledTotal = 0, revenueTotal = 0;
    weeks.forEach(w => {
      const t = weekTotals(w);
      topspeedCash += t.cash;
      capitalAccrued += t.capital;
      packagingAccrued += t.packaging;
      deliveredTotal += Number(w.delivered) || 0;
      cancelledTotal += Number(w.cancelled) || 0;
      revenueTotal += t.revenue;
    });
    legacy.forEach(b => {
      topspeedCash += Number(b.revenue) || 0;
      capitalAccrued += Number(b.capital) || 0;
      deliveredTotal += Number(b.delivered) || 0;
      cancelledTotal += Number(b.cancelled) || 0;
      revenueTotal += Number(b.revenue) || 0;
    });
    let adsTotal = 0;
    ads.forEach(a => { adsTotal += Number(a.amount) || 0; });
    legacy.forEach(b => { adsTotal += Number(b.ads) || 0; });

    const sumFund = (fund, type) => funds.filter(f => f.fund === fund && f.type === type).reduce((s, f) => s + Number(f.amount), 0);
    const packagingReserved = sumFund('packaging', 'reserve');
    const packagingSpent = sumFund('packaging', 'spend');
    const capitalReserved = sumFund('capital', 'reserve');
    const capitalSpent = sumFund('capital', 'spend');
    const employeeCost = funds.filter(f => f.fund === 'employee').reduce((s, f) => s + Number(f.amount), 0);
    const otherCost = funds.filter(f => f.fund === 'other').reduce((s, f) => s + Number(f.amount), 0);
    const personalCost = funds.filter(f => f.fund === 'personal').reduce((s, f) => s + Number(f.amount), 0);
    const injections = funds.filter(f => f.fund === 'injection').reduce((s, f) => s + Number(f.amount), 0);

    const packagingStillNeeded = packagingAccrued + packagingReserved - packagingSpent;
    const capitalStillNeeded = capitalAccrued + capitalReserved - capitalSpent;

    const cashIn = topspeedCash + injections;
    const cashOut = adsTotal + employeeCost + otherCost + personalCost + packagingSpent + capitalSpent;
    const cashOnHand = cashIn - cashOut;
    // A surplus (already ahead on stock/packaging) should never ADD to spendable cash -
    // it just means you owe $0 right now, not that you have extra money.
    const net = cashOnHand - Math.max(0, capitalStillNeeded) - Math.max(0, packagingStillNeeded);

    return {
      topspeedCash, injections, capitalAccrued, packagingAccrued, packagingReserved, packagingSpent,
      capitalReserved, capitalSpent, packagingStillNeeded, capitalStillNeeded,
      employeeCost, otherCost, personalCost, adsTotal, deliveredTotal, cancelledTotal, revenueTotal,
      cashIn, cashOut, cashOnHand, net,
    };
  }, [weeks, legacy, ads, funds, orders, pkgRates]);

  if (!unlocked) {
    const dots = Array.from({ length: 4 }).map((_, i) => (
      <div key={i} className={`pin-dot ${i < pinInput.length ? 'filled' : ''}`} />
    ));
    const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', '⌫'];
    return (
      <div className="gate">
        <div className="gate-card">
          <img src="https://cdn.shopify.com/s/files/1/0823/5171/8617/files/herjewels-logo.jpg?v=1784118069" alt="HerJewels" className="gate-mark" style={{objectFit:'cover'}}/>
          <h1 className="serif">HerJewels Money</h1>
          <p>Enter the shared PIN</p>
          <div className="pin-dots">{dots}</div>
          <div className="keypad">
            {keys.map((k, i) =>
              k === '' ? <div key={i} /> : (
                <button key={i} className={`key ${k === '⌫' ? 'ghost' : ''}`} onClick={() => handleKey(k)}>{k}</button>
              )
            )}
          </div>
          <div className="gate-err">{pinErr}</div>
        </div>
      </div>
    );
  }

  const TAB_LIST = ['dashboard', 'weeks', 'thenet', 'funds', 'personal', 'performance', 'products', 'ads', 'settings'];

  return (
    <div>
      {dbError && <div className="banner">⚠ {dbError}</div>}
      <div className="header">
        <div className="brand">
          <img src="https://cdn.shopify.com/s/files/1/0823/5171/8617/files/herjewels-logo.jpg?v=1784118069" alt="HerJewels" className="brand-mark" style={{objectFit:'cover'}}/>
          <div><h1>HerJewels</h1><span>Money & Capital Tracker</span></div>
        </div>
        <div className="tabs desktop-tabs">
          {TAB_LIST.map(t => (
            <div key={t} className={`tab ${tab === t ? 'active' : ''}`} onClick={() => setTab(t)}>
              {t === 'thenet' ? 'The Net' : t[0].toUpperCase() + t.slice(1)}
            </div>
          ))}
        </div>
      </div>
      <div className="body">
        {loading ? <div className="loading">Loading...</div> : (
          <>
            {tab === 'dashboard' && <Dashboard totals={totals} settings={settings} weeksCount={weeks.length} whish={whish} />}
            {tab === 'weeks' && <Weeks mode="topspeed" weeks={weeks} legacy={legacy} products={products} orders={orders} weekTotals={weekTotals} reload={loadAll} />}
            {tab === 'thenet' && <Weeks mode="thenet" weeks={weeks} legacy={legacy} products={products} orders={orders} weekTotals={weekTotals} reload={loadAll} />}
            {tab === 'funds' && <Funds funds={funds} totals={totals} reload={loadAll} />}
            {tab === 'personal' && <Personal funds={funds} totals={totals} reload={loadAll} />}
            {tab === 'performance' && <Performance orders={orders} ads={ads} products={products} pkgRates={pkgRates} />}
            {tab === 'products' && <Products products={products} pkgRates={pkgRates} reload={loadAll} />}
            {tab === 'ads' && <Ads ads={ads} legacy={legacy} reload={loadAll} />}
            {tab === 'settings' && <Settings settings={settings} reload={loadAll} />}
          </>
        )}
        <div className="signature mono">shared with your employee &middot; saves to your own database</div>
      </div>
      <div className="bottom-nav">
        {TAB_LIST.map(t => (
          <div key={t} className={`bottom-nav-item ${tab === t ? 'active' : ''}`} onClick={() => setTab(t)}>
            {t === 'thenet' ? 'The Net' : t[0].toUpperCase() + t.slice(1)}
          </div>
        ))}
      </div>
    </div>
  );
}

function Dashboard({ totals: c, settings, weeksCount, whish }) {
  const diff = (Number(settings.bank) || 0) - c.cashOnHand;
  const diffOk = Math.abs(diff) < 1;
  const whishNet = whish.orders.reduce((s, o) => s + o.net, 0);
  const whishUnshipped = whish.orders.filter(o => !o.shipped).length;
  return (
    <>
      <div className="kpis">
        <div className="kpi accent"><div className="lbl">Cash In</div><div className="val">{money(c.cashIn)}</div></div>
        <div className="kpi"><div className="lbl">Cash Out</div><div className="val">{money(c.cashOut)}</div></div>
        <div className="kpi good"><div className="lbl">Cash On Hand</div><div className="val">{money(c.cashOnHand)}</div></div>
        <div className="kpi good"><div className="lbl">Net - truly spendable</div><div className="val">{money(c.net)}</div></div>
      </div>

      <div className="panel">
        <h2>Whish received <small>paid with Whish Pay, not saved in a week yet &middot; kept separate, NOT in Cash On Hand</small></h2>
        {whish.err ? (
          <div className="flag">Could not load Whish orders: {whish.err}</div>
        ) : (
          <>
            <div className="kpis" style={{ marginBottom: 8 }}>
              <div className="kpi accent"><div className="lbl">Whish balance (after 2% fee)</div><div className="val">{whish.loading && !whish.orders.length ? '...' : money(whishNet)}</div></div>
              <div className="kpi"><div className="lbl">Orders</div><div className="val">{whish.orders.length}</div></div>
              <div className="kpi"><div className="lbl">Not shipped yet</div><div className="val">{whishUnshipped}</div></div>
            </div>
            {whish.orders.length > 0 && (
              <details>
                <summary className="mini" style={{ cursor: 'pointer' }}>Show the {whish.orders.length} orders</summary>
                <table className="tbl">
                  <thead><tr><td>Order</td><td>Placed</td><td>Total</td><td>After 2% fee</td><td>Shipped</td></tr></thead>
                  <tbody>
                    {whish.orders.map(o => (
                      <tr key={o.name}><td>{o.name}</td><td>{o.placedAt}</td><td>{money(o.gross)}</td><td>{money(o.net)}</td><td>{o.shipped ? 'Yes' : 'Not yet'}</td></tr>
                    ))}
                  </tbody>
                </table>
              </details>
            )}
            <div className="note">Counts Shopify orders paid with Whish Pay that are not cancelled or refunded and are not saved in any week. When you save an order in a Weeks or The Net page (as already-paid), it moves out of here and into Cash On Hand, so nothing is counted twice.</div>
          </>
        )}
      </div>

      <div className="panel">
        <h2>Capital <small>money you need to rebuy stock</small></h2>
        <table className="tbl">
          <tbody>
            <tr><td>Accrued (from real orders, all-time)</td><td>{money(c.capitalAccrued)}</td></tr>
            <tr><td>Extra you've reserved</td><td>{money(c.capitalReserved)}</td></tr>
            <tr><td>Already spent on stock</td><td className="neg">-{money(c.capitalSpent)}</td></tr>
            <tr><td><b>STILL NEEDED</b></td><td><b>{money(c.capitalStillNeeded)}</b></td></tr>
          </tbody>
        </table>
      </div>

      <div className="panel">
        <h2>Packaging <small>money you need to rebuy boxes/supplies</small></h2>
        <table className="tbl">
          <tbody>
            <tr><td>Accrued (from real orders, all-time)</td><td>{money(c.packagingAccrued)}</td></tr>
            <tr><td>Extra you've reserved</td><td>{money(c.packagingReserved)}</td></tr>
            <tr><td>Already spent on packaging</td><td className="neg">-{money(c.packagingSpent)}</td></tr>
            <tr><td><b>STILL NEEDED</b></td><td><b>{money(c.packagingStillNeeded)}</b></td></tr>
          </tbody>
        </table>
        <div className="note">Log purchases in the Funds tab whenever you actually buy stock or packaging - this updates automatically.</div>
      </div>

      <div className="panel">
        <h2>Business, all-time <small>{c.deliveredTotal} delivered &middot; {c.cancelledTotal} cancelled &middot; {weeksCount} weeks logged</small></h2>
        <table className="tbl">
          <tbody>
            <tr><td>Revenue (Topspeed + prepaid, all-time)</td><td>{money(c.revenueTotal)}</td></tr>
            <tr><td>Your own money added</td><td>{money(c.injections)}</td></tr>
            <tr><td>Ads spent, all-time</td><td className="neg">-{money(c.adsTotal)}</td></tr>
            <tr><td>Employee wages</td><td className="neg">-{money(c.employeeCost)}</td></tr>
            <tr><td>Other business expenses</td><td className="neg">-{money(c.otherCost)}</td></tr>
            <tr><td>Personal spending</td><td className="neg">-{money(c.personalCost)}</td></tr>
          </tbody>
        </table>
      </div>

      <div className="panel">
        <h2>Bank check</h2>
        <table className="tbl">
          <tbody>
            <tr><td>Cash On Hand (calculated)</td><td>{money(c.cashOnHand)}</td></tr>
            <tr><td>Your real bank balance</td><td>{money(settings.bank)}</td></tr>
          </tbody>
        </table>
        <div className={`flag ${diffOk ? 'ok' : ''}`}>
          {diffOk ? 'Matches. Good.' : `Off by ${money(Math.abs(diff))} - ${diff > 0 ? 'you have more than expected' : 'check recent spend'}.`}
        </div>
      </div>
    </>
  );
}

function Weeks({ weeks: allWeeks, legacy, products, orders, weekTotals, reload, mode = 'topspeed' }) {
  const isNet = mode === 'thenet';
  const weeks = allWeeks.filter(w => isNet ? w.kind === 'thenet' : w.kind !== 'thenet');
  const codKind = isNet ? 'thenet' : 'topspeed';
  const [expanded, setExpanded] = useState({});
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [label, setLabel] = useState('');
  const [date, setDate] = useState(todayStr());
  const [delivered, setDelivered] = useState('');
  const [cancelled, setCancelled] = useState('');
  const [revenueCod, setRevenueCod] = useState('');
  const [filter, setFilter] = useState('');
  const [qty, setQty] = useState({}); // productId -> {cod, paid}
  const [saving, setSaving] = useState(false);
  const [trackingCod, setTrackingCod] = useState('');
  const [trackingPaid, setTrackingPaid] = useState('');
  const [looking, setLooking] = useState(false);
  const [lookupResult, setLookupResult] = useState(null);
  const [matchedOrders, setMatchedOrders] = useState([]); // {..., isPaidBox: true/false}
  const [netRate, setNetRate] = useState('89500'); // LBP per $1, used only for The Net Excel
  const [netInfo, setNetInfo] = useState(null); // { fees: {label: fee}, cod: {label: usd-equivalent}, rows, usd, lbp, feeTotal }

  const filtered = products.filter(p =>
    !filter || (p.name + ' ' + (p.variant || '')).toLowerCase().includes(filter.toLowerCase())
  );

  const liveCapital = useMemo(() => {
    let capital = 0;
    products.forEach(p => {
      const q = qty[p.id] || {};
      capital += ((Number(q.cod) || 0) + (Number(q.paid) || 0)) * Number(p.cost);
    });
    return capital;
  }, [qty, products]);

  const livePaidRevenue = useMemo(() => {
    return matchedOrders.filter(o => o.isPaidBox).reduce((s, o) => s + o.total * 0.98, 0);
  }, [matchedOrders]);

  function matchProduct(title, variant) {
    const t = (title || '').trim().toLowerCase();
    const v = (variant || '').trim().toLowerCase();
    let hit = products.find(p => p.name.trim().toLowerCase() === t && (p.variant || '').trim().toLowerCase() === v);
    if (hit) return hit;
    hit = products.find(p => p.name.trim().toLowerCase() === t);
    if (hit) return hit;
    hit = products.find(p => t.includes(p.name.trim().toLowerCase()) || p.name.trim().toLowerCase().includes(t));
    return hit || null;
  }

  function startAdd() {
    setAdding(true); setEditingId(null);
    setLabel(''); setDate(todayStr()); setDelivered(''); setCancelled('');
    setRevenueCod(''); setFilter(''); setQty({});
    setTrackingCod(''); setTrackingPaid(''); setLookupResult(null); setMatchedOrders([]); setNetInfo(null);
  }

  function startEditWeek(w) {
    setAdding(true); setEditingId(w.id);
    setLabel(w.label); setDate(w.week_date);
    setDelivered(String(w.delivered ?? '')); setCancelled(String(w.cancelled ?? ''));
    setRevenueCod(String(w.revenue_cod ?? ''));
    setFilter('');
    const q = {};
    (w.items || []).forEach(it => { q[it.product_id] = { cod: it.qty_cod || '', paid: it.qty_paid || '' }; });
    setQty(q);
    const savedOrders = orders.filter(o => o.week_id === w.id);
    setTrackingCod(savedOrders.filter(o => o.kind === codKind).map(o => o.tracking_number).filter(Boolean).join('\n'));
    setTrackingPaid(savedOrders.filter(o => o.kind === 'prepaid').map(o => o.tracking_number).filter(Boolean).join('\n'));
    setLookupResult(null); setMatchedOrders([]); // re-run "Look up" to refresh order records if you change anything
    setExpanded(e => ({ ...e, [w.id]: false }));
  }

  async function lookupTracking(codOverride, paidOverride, infoOverride) {
    const info = infoOverride || netInfo;
    const codList = (codOverride ?? trackingCod).split(/[\n,]+/).map(s => s.trim()).filter(Boolean);
    const paidList = (paidOverride ?? trackingPaid).split(/[\n,]+/).map(s => s.trim()).filter(Boolean);
    const all = [...codList, ...paidList];
    if (!all.length) return;
    setLooking(true);
    setLookupResult(null);
    try {
      const res = await fetch('/api/shopify-lookup', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trackingNumbers: all }),
      });
      const data = await res.json();
      if (data.error) { alert('Lookup failed: ' + data.error); setLooking(false); return; }

      const codSet = new Set(codList.map(t => t.replace(/\s+/g, '').toUpperCase()));
      const paidSet = new Set(paidList.map(t => t.replace(/\s+/g, '').toUpperCase()));

      // Every lookup REPLACES the quantities entirely - never adds on top of
      // whatever was already there (that's what caused impossible totals like 305).
      const newQty = {};
      let unmatchedProducts = new Set();
      const withClassification = data.matched.map(order => {
        const normTrack = (order.matchedInput || order.trackingNumber || '').replace(/\s+/g, '').toUpperCase();
        const isPaidBox = paidSet.has(normTrack) && !codSet.has(normTrack);
        order.lineItems.forEach(li => {
          const p = matchProduct(li.title, li.variant);
          if (!p) { unmatchedProducts.add(li.title + (li.variant ? ' - ' + li.variant : '')); return; }
          const key = isPaidBox ? 'paid' : 'cod';
          const existing = newQty[p.id] || {};
          newQty[p.id] = { ...existing, [key]: (Number(existing[key]) || 0) + li.quantity };
        });
        return { ...order, isPaidBox };
      });
      setQty(newQty);
      setMatchedOrders(withClassification);
      const codCount = withClassification.filter(o => !o.isPaidBox).length;
      const paidCount = withClassification.filter(o => o.isPaidBox).length;
      setDelivered(String(codCount)); // Delivered now comes from real matched orders, not a typed guess
      setLookupResult({
        matchedCount: data.matched.length,
        codCount, paidCount,
        notFound: data.notFound,
        unmatchedProducts: [...unmatchedProducts],
        matches: withClassification.map(o => {
          const key = (o.matchedInput || o.trackingNumber || '').replace(/\s+/g, '').toLowerCase();
          const excel = info && info.cod[key] !== undefined ? info.cod[key] : null;
          const diff = excel !== null && !o.isPaidBox ? Math.round((o.total - excel) * 100) / 100 : null;
          return { tracking: o.trackingNumber || o.matchedInput, orderName: o.name, isPaidBox: o.isPaidBox, total: o.total, excel, diff };
        }),
        totalCapital: withClassification.reduce((sum, o) => sum + o.lineItems.reduce((c, li) => { const pp = matchProduct(li.title, li.variant); return c + (pp ? li.quantity * pp.cost : 0); }, 0), 0),
      });
    } catch (err) {
      alert('Lookup failed: ' + err.message);
    }
    setLooking(false);
  }

  async function importNetExcel(file) {
    if (!file) return;
    try {
      const XLSX = await import('xlsx');
      const buf = await file.arrayBuffer();
      const wb = XLSX.read(buf, { type: 'array' });
      const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: null });
      const rate = Number(netRate) || 89500;
      const fees = {}, cod = {};
      const codLabels = [], paidLabels = [];
      let usd = 0, lbp = 0, feeTotal = 0;
      rows.forEach(r => {
        const label = String(r.UPOAlternateReference || '').trim();
        if (!/^herjewels-\d+$/i.test(label)) return; // skips blank and Total rows
        const key = label.toLowerCase();
        const u = Number(r.CODAmountUSD) || 0, l = Number(r.CODAmountLBP) || 0, f = Number(r.UPOTotalPrice) || 0;
        fees[key] = f; feeTotal += f;
        if (u > 0 || l > 0) { codLabels.push(label); cod[key] = u + l / rate; usd += u; lbp += l; }
        else paidLabels.push(label);
      });
      if (!codLabels.length && !paidLabels.length) { alert('No herjewels-XXXX rows found in this file.'); return; }
      const codText = codLabels.join('\n'), paidText = paidLabels.join('\n');
      const info = { fees, cod, rows: codLabels.length + paidLabels.length, usd, lbp, feeTotal };
      const net = Math.round((usd + lbp / rate - feeTotal) * 100) / 100;
      setNetInfo(info);
      setTrackingCod(codText); setTrackingPaid(paidText);
      setDelivered(String(codLabels.length));
      setRevenueCod(String(net));
      if (!label) setLabel('The Net payout');
      await lookupTracking(codText, paidText, info);
    } catch (err) {
      alert('Could not read the Excel: ' + err.message);
    }
  }

  async function saveWeek() {
    setSaving(true);
    try {
      // Whish takes a 2% cut - the real cash you receive is 98% of the order total.
      const paidRevenue = matchedOrders.filter(o => o.isPaidBox).reduce((s, o) => s + o.total * 0.98, 0);
      const paidOrderCount = matchedOrders.filter(o => o.isPaidBox).length;

      const payload = {
        label: label || `Week ${date}`, week_date: date, kind: codKind,
        delivered: Number(delivered) || 0, cancelled: Number(cancelled) || 0,
        revenue_cod: Number(revenueCod) || 0, revenue_paid: paidRevenue, paid_orders: paidOrderCount,
      };

      let weekId = editingId;
      if (editingId) {
        const { error: uerr } = await supabase.from('weeks').update(payload).eq('id', editingId);
        if (uerr) throw uerr;
        const { error: derr } = await supabase.from('week_items').delete().eq('week_id', editingId);
        if (derr) throw derr;
      } else {
        const { data: weekRow, error: werr } = await supabase.from('weeks').insert(payload).select().single();
        if (werr) throw werr;
        weekId = weekRow.id;
      }

      const itemsToInsert = [];
      products.forEach(p => {
        const q = qty[p.id] || {};
        const cod = Number(q.cod) || 0, paid = Number(q.paid) || 0;
        if (cod > 0 || paid > 0) {
          itemsToInsert.push({
            week_id: weekId, product_id: p.id,
            qty_cod: cod, qty_paid: paid,
            unit_price: p.price, unit_cost: p.cost,
          });
        }
      });
      if (itemsToInsert.length) {
        const { error: ierr } = await supabase.from('week_items').insert(itemsToInsert);
        if (ierr) throw ierr;
      }

      // Only touch saved order records if a fresh lookup ran this session -
      // editing other fields (like Delivered count) must never wipe them out.
      if (matchedOrders.length) {
        await supabase.from('orders').delete().eq('week_id', weekId);

        const codMatched = matchedOrders.filter(o => !o.isPaidBox);
        const grossCod = codMatched.reduce((s, o) => s + o.total, 0);
        const netCod = Number(revenueCod) || 0;
        let avgFee = codMatched.length ? (grossCod - netCod) / codMatched.length : 3.5;
        if (!isFinite(avgFee) || avgFee < 0 || avgFee > 6) avgFee = 3.5;

        const orderRows = matchedOrders.map(o => {
          let capital = 0;
          o.lineItems.forEach(li => {
            const p = matchProduct(li.title, li.variant);
            if (p) capital += li.quantity * p.cost;
          });
          return {
            order_name: o.name, tracking_number: o.trackingNumber,
            placed_at: (o.createdAt || '').slice(0, 10) || date,
            total: o.total, capital, fee: o.isPaidBox ? (o.total * 0.02) : (netInfo && netInfo.fees[(o.matchedInput || o.trackingNumber || '').replace(/\s+/g, '').toLowerCase()] !== undefined ? netInfo.fees[(o.matchedInput || o.trackingNumber || '').replace(/\s+/g, '').toLowerCase()] : avgFee),
            kind: o.isPaidBox ? 'prepaid' : codKind, week_id: weekId,
          };
        });
        const { error: oerr } = await supabase.from('orders').insert(orderRows);
        if (oerr) throw oerr;
      }

      setAdding(false); setEditingId(null);
      await reload();
    } catch (err) {
      alert('Could not save: ' + (err.message || JSON.stringify(err)));
    }
    setSaving(false);
  }

  async function deleteWeek(id) {
    if (!confirm('Delete this week?')) return;
    await supabase.from('week_items').delete().eq('week_id', id);
    await supabase.from('weeks').delete().eq('id', id);
    await reload();
  }

  return (
    <div className="panel">
      {isNet ? <h2>The Net <small>one entry per payout Excel - COD and already-paid orders together</small></h2> : <h2>Weeks <small>one entry per Topspeed paper - COD and already-paid orders together, exactly like the real paper</small></h2>}
      <table className="tbl">
        <thead>
          <tr><th>Week</th><th>Delivered (COD)</th><th>Prepaid</th><th>Cancelled</th><th>Revenue</th><th>{isNet ? 'Cash - The Net' : 'Cash - Topspeed'}</th><th>Cash - Prepaid</th><th>Capital</th><th>Packaging</th><th></th></tr>
        </thead>
        <tbody>
          {(isNet ? [] : legacy).map(b => (
            <tr key={'lg' + b.id} style={{ opacity: .65 }}>
              <td>{b.label} <span className="mini">(legacy)</span></td>
              <td>{b.delivered}</td><td>0</td><td>{b.cancelled}</td>
              <td>{money(b.revenue)}</td><td>{money(b.revenue)}</td><td>$0.00</td><td>{money(b.capital)}</td><td>-</td><td></td>
            </tr>
          ))}
          {weeks.map(w => {
            const t = weekTotals(w);
            const isOpen = expanded[w.id];
            const nonZero = (w.items || []).filter(it => it.qty_cod > 0 || it.qty_paid > 0);
            return (
              <>
                <tr key={w.id}>
                  <td>
                    <button className="expand" onClick={() => setExpanded(e => ({ ...e, [w.id]: !e[w.id] }))}>{isOpen ? '▾' : '▸'}</button>
                    {w.label} <span className="mini">({w.week_date})</span>
                  </td>
                  <td>{w.delivered}</td><td>{w.paid_orders || 0}</td><td>{w.cancelled}</td>
                  <td>{money(t.revenue)}</td><td>{money(t.cashTopspeed)}</td><td>{money(t.cashPaid)}</td><td>{money(t.capital)}</td><td>{money(t.packaging)}</td>
                  <td>
                    <button className="expand" onClick={() => startEditWeek(w)}>Edit</button>
                    <button className="del" onClick={() => deleteWeek(w.id)}>✕</button>
                  </td>
                </tr>
                {isOpen && (
                  <tr><td colSpan={10}>
                    <div className="week-detail">
                      {nonZero.length ? nonZero.map((it, idx) => {
                        const p = products.find(pp => pp.id === it.product_id);
                        return (
                          <div key={idx} className="mini">
                            {p ? p.name + (p.variant ? ' - ' + p.variant : '') : 'Unknown product'}:
                            {' '}COD <b>{it.qty_cod}</b> &middot; Already paid <b>{it.qty_paid}</b> &middot; capital {money((it.qty_cod + it.qty_paid) * it.unit_cost)}
                          </div>
                        );
                      }) : <div className="mini">No products logged.</div>}
                      <div className="mini" style={{marginTop:8,paddingTop:8,borderTop:'1px dashed var(--line)'}}>
                        <b>COD orders:</b> {orders.filter(o => o.week_id === w.id && o.kind === codKind).map(o => `${o.order_name} (${o.tracking_number})`).join(', ') || 'none'}
                      </div>
                      <div className="mini">
                        <b>Already-paid orders:</b> {orders.filter(o => o.week_id === w.id && o.kind === 'prepaid').map(o => `${o.order_name} (${o.tracking_number})`).join(', ') || 'none'}
                      </div>
                    </div>
                  </td></tr>
                )}
              </>
            );
          })}
        </tbody>
      </table>

      {!adding && <div style={{ marginTop: 14 }}><button className="btn gold" onClick={startAdd}>+ Add this week's paper</button></div>}

      {adding && (
        <div className="week-detail" style={{ borderTop: '2px solid var(--gold)', marginTop: 16, paddingTop: 16 }}>
          <div className="newweek-grid">
            <div className="field"><label>Week label</label><input value={label} onChange={e => setLabel(e.target.value)} placeholder="19 Aug paper" /></div>
            <div className="field"><label>Paper date - Dashboard filters by THIS</label><input type="date" value={date} onChange={e => setDate(e.target.value)} style={{ border: '2px solid var(--gold)' }} /></div>
            <div className="field"><label>Delivered (COD) - auto-fills after lookup</label><input type="number" value={delivered} onChange={e => setDelivered(e.target.value)} /></div>
            <div className="field"><label>Cancelled orders</label><input type="number" value={cancelled} onChange={e => setCancelled(e.target.value)} /></div>
          </div>
          <div className="newweek-grid">
            <div className="field"><label>Revenue - COD ({isNet ? 'cash The Net pays you, after fees' : 'Topspeed\'s "Amount To Be Paid", already net'})</label><input type="number" step="0.01" value={revenueCod} onChange={e => setRevenueCod(e.target.value)} /></div>
          </div>
          <div className="note" style={{ marginBottom: 10 }}>Revenue - Paid calculates itself below, from the real Shopify totals of whatever you paste into the second box.</div>

          {isNet && <div className="week-detail" style={{ background: '#fff7e0', marginBottom: 14 }}>
            <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--muted)', marginBottom: 6 }}>
              The Net payout Excel - fills everything below (orders, fees, cash received)
            </label>
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
              <input type="file" accept=".xlsx,.xls" onChange={e => { importNetExcel(e.target.files[0]); e.target.value = ''; }} />
              <span className="mini">LBP rate $1 =</span>
              <input type="number" value={netRate} onChange={e => setNetRate(e.target.value)} style={{ width: 100 }} />
            </div>
            {netInfo && (
              <div className="note" style={{ marginTop: 8 }}>
                {netInfo.rows} orders - COD ${netInfo.usd.toFixed(2)} + {netInfo.lbp.toLocaleString()} LBP - fees ${netInfo.feeTotal.toFixed(2)} = <b>expected cash ${(netInfo.usd + netInfo.lbp / (Number(netRate) || 89500) - netInfo.feeTotal).toFixed(2)}</b> (already in Revenue - COD above; change it if The Net paid a different amount)
              </div>
            )}
          </div>}

          <div className="week-detail" style={{ background: '#f4f0e2', marginBottom: 14 }}>
            <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--muted)', marginBottom: 6 }}>
              {isNet ? 'COD orders - order numbers (1558, #1558) or labels (herjewels-1558)' : 'COD tracking numbers - orders Topspeed is collecting cash for'}
            </label>
            <textarea
              value={trackingCod}
              onChange={e => setTrackingCod(e.target.value)}
              rows={3}
              style={{ width: '100%', padding: 8, border: '1px solid var(--line)', borderRadius: 8, fontSize: 12.5, fontFamily: 'IBM Plex Mono, monospace', marginBottom: 12 }}
              placeholder={'SS0033487 34\nSS0033487 33\n...'}
            />
            <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--muted)', marginBottom: 6 }}>
              Already-paid tracking numbers - Whish/manual. No Topspeed fee, but Whish keeps 2% - real cash calculates automatically.
            </label>
            <textarea
              value={trackingPaid}
              onChange={e => setTrackingPaid(e.target.value)}
              rows={2}
              style={{ width: '100%', padding: 8, border: '1px solid var(--line)', borderRadius: 8, fontSize: 12.5, fontFamily: 'IBM Plex Mono, monospace' }}
              placeholder={'SS0033487 21'}
            />
            <div style={{ marginTop: 8 }}>
              <button className="btn gold" onClick={() => lookupTracking()} disabled={looking}>{looking ? 'Looking up...' : 'Look up in Shopify'}</button>
            </div>
            {lookupResult && (
              <div className="note" style={{ marginTop: 8 }}>
                Matched {lookupResult.matchedCount} orders - {lookupResult.codCount} COD, {lookupResult.paidCount} already paid. Capital for these orders: {money(lookupResult.totalCapital || 0)}. Product quantities filled in below.
                {lookupResult.notFound.length > 0 && (
                  <div style={{ color: 'var(--bad)', marginTop: 4 }}>
                    Not found ({lookupResult.notFound.length}): {lookupResult.notFound.join(', ')}
                  </div>
                )}
                {lookupResult.unmatchedProducts.length > 0 && (
                  <div style={{ color: 'var(--warn)', marginTop: 4 }}>
                    Product not in your Products tab: {lookupResult.unmatchedProducts.join(', ')}
                  </div>
                )}
                {lookupResult.matches.length > 0 && (
                  <div style={{ marginTop: 10, maxHeight: 220, overflowY: 'auto', border: '1px solid var(--line)', borderRadius: 8, padding: 8, background: '#fff' }}>
                    <div style={{ fontWeight: 700, marginBottom: 4 }}>Tracking → Order number:</div>
                    {[...lookupResult.matches].sort((a, b) => (a.isPaidBox === b.isPaidBox ? 0 : a.isPaidBox ? 1 : -1)).map((m, i) => (
                      <div key={i} style={{ display: 'flex', justifyContent: 'space-between', fontFamily: 'IBM Plex Mono, monospace', fontSize: 11.5 }}>
                        <span>{m.tracking}</span>
                        <span style={{ fontWeight: 700, color: m.isPaidBox ? 'var(--good)' : 'var(--ink)' }}>{m.orderName} {m.isPaidBox ? '(paid)' : ''}{m.diff !== null && Math.abs(m.diff) >= 1 ? <span style={{ color: 'var(--bad)' }}> Shopify ${m.total.toFixed(2)} vs Excel ${m.excel.toFixed(2)}</span> : null}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          <input className="search" placeholder="Search a product..." value={filter} onChange={e => setFilter(e.target.value)} />
          <div className="qtyhead"><div>Product</div><div>COD</div><div>Paid</div><div>Capital</div></div>
          <div className="qtygrid">
            {filtered.map(p => {
              const q = qty[p.id] || {};
              const lineCap = ((Number(q.cod) || 0) + (Number(q.paid) || 0)) * p.cost;
              return (
                <div key={p.id} className="qtyrow">
                  <div><span className="pname">{p.name}</span>{p.variant ? <span className="pvariant"> - {p.variant}</span> : null}</div>
                  <input type="number" min="0" value={q.cod || ''} onChange={e => setQty(s => ({ ...s, [p.id]: { ...s[p.id], cod: e.target.value } }))} />
                  <input type="number" min="0" value={q.paid || ''} onChange={e => setQty(s => ({ ...s, [p.id]: { ...s[p.id], paid: e.target.value } }))} />
                  <div className="lineval">{money(lineCap)}</div>
                </div>
              );
            })}
          </div>
          <div className="livebar"><span>Revenue: <b>{money((Number(revenueCod) || 0) + livePaidRevenue)}</b></span><span>Capital: <b>{money(liveCapital)}</b></span></div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn gold" onClick={saveWeek} disabled={saving}>{saving ? 'Saving...' : editingId ? 'Update week' : 'Save week'}</button>
            <button className="btn ghost2" onClick={() => { setAdding(false); setEditingId(null); }}>Cancel</button>
          </div>
          <div className="note">One paper, one entry. COD gets a delivery fee deducted automatically; already-paid does not.</div>
        </div>
      )}
    </div>
  );
}

function Funds({ funds, totals, reload }) {
  const [fund, setFund] = useState('packaging');
  const [type, setType] = useState('spend');
  const [label, setLabel] = useState('');
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(todayStr());
  const [editing, setEditing] = useState({}); // id -> {type, label, amount, entry_date}

  const fundList = {
    packaging: { title: 'Packaging', accrued: totals.packagingAccrued, reserved: totals.packagingReserved, spent: totals.packagingSpent, needed: totals.packagingStillNeeded, hasReserve: true },
    capital: { title: 'Capital (stock)', accrued: totals.capitalAccrued, reserved: totals.capitalReserved, spent: totals.capitalSpent, needed: totals.capitalStillNeeded, hasReserve: true },
    employee: { title: 'Employee wages', spent: totals.employeeCost, hasReserve: false },
    other: { title: 'Business - Other', spent: totals.otherCost, hasReserve: false },
    injection: { title: 'Your own money added', spent: totals.injections, hasReserve: false, isIncome: true },
  };
  // 'personal' also exists as a fund category (see the Personal tab) - shown here read-only
  // so you can still see and reassign old mixed entries, but new personal spending goes in its own tab.
  const allFundList = { ...fundList, personal: { title: 'Personal spending', spent: totals.personalCost, hasReserve: false } };

  async function addEntry() {
    if (!amount) return;
    const finalType = fund === 'injection' ? 'add' : (fundList[fund].hasReserve ? type : 'spend');
    const finalLabel = label || `${fundList[fund].title}, ${date}`;
    const { error } = await supabase.from('fund_entries').insert({
      fund, type: finalType, label: finalLabel, amount: Number(amount), entry_date: date,
    });
    if (error) { alert('Could not add: ' + error.message); return; }
    setLabel(''); setAmount('');
    await reload();
  }
  async function deleteEntry(id) {
    if (!confirm('Delete this entry? This cannot be undone.')) return;
    await supabase.from('fund_entries').delete().eq('id', id);
    await reload();
  }
  function startEdit(f) {
    setEditing(e => ({ ...e, [f.id]: { fund: f.fund, type: f.type, label: f.label, amount: f.amount, entry_date: f.entry_date } }));
  }
  async function saveEdit(id) {
    const v = editing[id];
    const { error } = await supabase.from('fund_entries').update({
      fund: v.fund, type: v.type, label: v.label, amount: Number(v.amount) || 0, entry_date: v.entry_date,
    }).eq('id', id);
    if (error) { alert('Could not save: ' + error.message); return; }
    setEditing(e => { const c = { ...e }; delete c[id]; return c; });
    await reload();
  }

  return (
    <>
      <div className="panel">
        <h2>Funds <small>log a purchase whenever you spend on stock or packaging - or set money aside ahead of time</small></h2>
        <div className="kpis" style={{ gridTemplateColumns: 'repeat(2, 1fr)', marginBottom: 18 }}>
          <div className="kpi warn"><div className="lbl">Capital still needed</div><div className="val">{money(totals.capitalStillNeeded)}</div></div>
          <div className="kpi warn"><div className="lbl">Packaging still needed</div><div className="val">{money(totals.packagingStillNeeded)}</div></div>
        </div>

        <div className="newweek-grid" style={{ gridTemplateColumns: '1fr 1fr 1fr 1fr 1fr auto' }}>
          <div className="field">
            <label>Fund</label>
            <select value={fund} onChange={e => setFund(e.target.value)} style={{width:'100%',padding:'8px 9px',border:'1px solid var(--line)',borderRadius:8,fontSize:13,background:'#fbfaf6'}}>
              <option value="packaging">Packaging</option>
              <option value="capital">Capital (stock)</option>
              <option value="employee">Employee wages</option>
              <option value="other">Other expense</option>
              <option value="injection">Your own money added</option>
            </select>
          </div>
          {fundList[fund].hasReserve && (
            <div className="field">
              <label>Type</label>
              <select value={type} onChange={e => setType(e.target.value)} style={{width:'100%',padding:'8px 9px',border:'1px solid var(--line)',borderRadius:8,fontSize:13,background:'#fbfaf6'}}>
                <option value="spend">Spent (bought it)</option>
                <option value="reserve">Reserve (set aside)</option>
              </select>
            </div>
          )}
          <div className="field"><label>Note</label><input value={label} onChange={e => setLabel(e.target.value)} placeholder="optional" /></div>
          <div className="field"><label>Date</label><input type="date" value={date} onChange={e => setDate(e.target.value)} /></div>
          <div className="field"><label>Amount $</label><input type="number" step="0.01" value={amount} onChange={e => setAmount(e.target.value)} /></div>
          <button className="btn gold" onClick={addEntry}>Add</button>
        </div>
      </div>

      {Object.entries(allFundList).map(([key, info]) => {
        const entries = funds.filter(f => f.fund === key);
        if (!entries.length && info.hasReserve === false) return null;
        const canReassign = key === 'other' || key === 'personal';
        return (
          <div className="panel" key={key}>
            <h2>{info.title}
              {info.hasReserve && <small>accrued {money(info.accrued)} + reserved {money(info.reserved)} - spent {money(info.spent)} = needed {money(info.needed)}</small>}
              {key === 'personal' && <small>see the Personal tab for the full breakdown</small>}
            </h2>
            <table className="tbl">
              <thead><tr><th>Date</th><th>Note</th>{info.hasReserve && <th>Type</th>}{canReassign && <th>Category</th>}<th>Amount</th><th></th></tr></thead>
              <tbody>
                {entries.length === 0 && <tr><td colSpan={info.hasReserve || canReassign ? 4 : 3} className="mini">No entries yet.</td></tr>}
                {entries.map(f => {
                  const ed = editing[f.id];
                  if (ed) {
                    return (
                      <tr key={f.id}>
                        <td><input type="date" value={ed.entry_date} onChange={e => setEditing(s => ({ ...s, [f.id]: { ...s[f.id], entry_date: e.target.value } }))} style={{ minWidth: 130 }} /></td>
                        <td><input value={ed.label} onChange={e => setEditing(s => ({ ...s, [f.id]: { ...s[f.id], label: e.target.value } }))} style={{ width: '100%' }} /></td>
                        {info.hasReserve && (
                          <td>
                            <select value={ed.type} onChange={e => setEditing(s => ({ ...s, [f.id]: { ...s[f.id], type: e.target.value } }))} style={{ width: '100%', padding: '4px 6px' }}>
                              <option value="spend">Spent</option>
                              <option value="reserve">Reserved</option>
                            </select>
                          </td>
                        )}
                        {canReassign && (
                          <td>
                            <select value={ed.fund} onChange={e => setEditing(s => ({ ...s, [f.id]: { ...s[f.id], fund: e.target.value } }))} style={{ width: '100%', padding: '4px 6px' }}>
                              <option value="other">Business</option>
                              <option value="personal">Personal</option>
                            </select>
                          </td>
                        )}
                        <td><input type="number" step="0.01" value={ed.amount} onChange={e => setEditing(s => ({ ...s, [f.id]: { ...s[f.id], amount: e.target.value } }))} style={{ width: 80 }} /></td>
                        <td>
                          <button className="btn gold" style={{ padding: '4px 10px', fontSize: 11 }} onClick={() => saveEdit(f.id)}>Save</button>
                          <button className="expand" onClick={() => setEditing(e => { const c = { ...e }; delete c[f.id]; return c; })}>Cancel</button>
                        </td>
                      </tr>
                    );
                  }
                  return (
                    <tr key={f.id}>
                      <td>{f.entry_date}</td><td>{f.label}</td>
                      {info.hasReserve && <td>{f.type === 'reserve' ? 'Reserved' : 'Spent'}</td>}
                      {canReassign && <td>{key === 'personal' ? 'Personal' : 'Business'}</td>}
                      <td>{money(f.amount)}</td>
                      <td>
                        <button className="expand" onClick={() => startEdit(f)}>Edit</button>
                        <button className="del" onClick={() => deleteEntry(f.id)}>✕</button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        );
      })}
    </>
  );
}

function Personal({ funds, totals, reload }) {
  const [label, setLabel] = useState('');
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(todayStr());
  const [editing, setEditing] = useState({});

  const allPersonal = funds.filter(f => f.fund === 'personal');
  const earliest = allPersonal.length ? allPersonal.map(f => f.entry_date).reduce((a, b) => (a < b ? a : b)) : todayStr();
  const [from, setFrom] = useState(earliest);
  const [to, setTo] = useState(todayStr());

  const entries = allPersonal
    .filter(f => f.entry_date >= from && f.entry_date <= to)
    .sort((a, b) => b.entry_date.localeCompare(a.entry_date));
  const rangeTotal = entries.reduce((s, f) => s + Number(f.amount), 0);

  function setThisWeek() {
    const end = new Date(); const start = new Date(); start.setDate(end.getDate() - 6);
    setFrom(start.toISOString().slice(0, 10)); setTo(end.toISOString().slice(0, 10));
  }
  function setThisMonth() {
    const now = new Date();
    setFrom(new Date(now.getFullYear(), now.getMonth(), 1).toISOString().slice(0, 10));
    setTo(todayStr());
  }
  function setAllTime() { setFrom(earliest); setTo(todayStr()); }

  async function addEntry() {
    if (!amount) return;
    const finalLabel = label || `Personal, ${date}`;
    const { error } = await supabase.from('fund_entries').insert({
      fund: 'personal', type: 'spend', label: finalLabel, amount: Number(amount), entry_date: date,
    });
    if (error) { alert('Could not add: ' + error.message); return; }
    setLabel(''); setAmount('');
    await reload();
  }
  async function deleteEntry(id) {
    if (!confirm('Delete this entry? This cannot be undone.')) return;
    await supabase.from('fund_entries').delete().eq('id', id);
    await reload();
  }
  function startEdit(f) {
    setEditing(e => ({ ...e, [f.id]: { label: f.label, amount: f.amount, entry_date: f.entry_date } }));
  }
  async function saveEdit(id) {
    const v = editing[id];
    const { error } = await supabase.from('fund_entries').update({
      label: v.label, amount: Number(v.amount) || 0, entry_date: v.entry_date,
    }).eq('id', id);
    if (error) { alert('Could not save: ' + error.message); return; }
    setEditing(e => { const c = { ...e }; delete c[id]; return c; });
    await reload();
  }

  return (
    <>
      <div className="daterange">
        <div className="field"><label>From</label><input type="date" value={from} onChange={e => setFrom(e.target.value)} /></div>
        <div className="field"><label>To</label><input type="date" value={to} onChange={e => setTo(e.target.value)} /></div>
        <button className="btn ghost2" onClick={setThisWeek}>This week</button>
        <button className="btn ghost2" onClick={setThisMonth}>This month</button>
        <button className="btn ghost2" onClick={setAllTime}>All time</button>
      </div>
      <div className="kpis" style={{ gridTemplateColumns: '1fr 1fr' }}>
        <div className="kpi warn"><div className="lbl">Spent in this range</div><div className="val">{money(rangeTotal)}</div></div>
        <div className="kpi warn"><div className="lbl">Total spent, all-time</div><div className="val">{money(totals.personalCost)}</div></div>
      </div>
      <div className="panel">
        <h2>Personal spending <small>coffee, going out, anything that isn't the business - kept separate from Business - Other</small></h2>
        <table className="tbl">
          <thead><tr><th>Date</th><th>Note</th><th>Amount</th><th></th></tr></thead>
          <tbody>
            {entries.length === 0 && <tr><td colSpan={3} className="mini">No entries yet.</td></tr>}
            {entries.map(f => {
              const ed = editing[f.id];
              if (ed) {
                return (
                  <tr key={f.id}>
                    <td><input type="date" value={ed.entry_date} onChange={e => setEditing(s => ({ ...s, [f.id]: { ...s[f.id], entry_date: e.target.value } }))} style={{ minWidth: 130 }} /></td>
                    <td><input value={ed.label} onChange={e => setEditing(s => ({ ...s, [f.id]: { ...s[f.id], label: e.target.value } }))} style={{ width: '100%' }} /></td>
                    <td><input type="number" step="0.01" value={ed.amount} onChange={e => setEditing(s => ({ ...s, [f.id]: { ...s[f.id], amount: e.target.value } }))} style={{ width: 80 }} /></td>
                    <td>
                      <button className="btn gold" style={{ padding: '4px 10px', fontSize: 11 }} onClick={() => saveEdit(f.id)}>Save</button>
                      <button className="expand" onClick={() => setEditing(e => { const c = { ...e }; delete c[f.id]; return c; })}>Cancel</button>
                    </td>
                  </tr>
                );
              }
              return (
                <tr key={f.id}>
                  <td>{f.entry_date}</td><td>{f.label}</td><td>{money(f.amount)}</td>
                  <td>
                    <button className="expand" onClick={() => startEdit(f)}>Edit</button>
                    <button className="del" onClick={() => deleteEntry(f.id)}>✕</button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <div className="newweek-grid" style={{ marginTop: 14, gridTemplateColumns: '2fr 1fr 1fr auto' }}>
          <div className="field"><label>Note</label><input value={label} onChange={e => setLabel(e.target.value)} placeholder="coffee, lunch, etc." /></div>
          <div className="field"><label>Date</label><input type="date" value={date} onChange={e => setDate(e.target.value)} /></div>
          <div className="field"><label>Amount $</label><input type="number" step="0.01" value={amount} onChange={e => setAmount(e.target.value)} /></div>
          <button className="btn gold" onClick={addEntry}>Add</button>
        </div>
        <div className="note">This still counts in Cash Out on the Dashboard (it's real money leaving), but stays visible here separately from business costs.</div>
      </div>
    </>
  );
}

function PackagingCost({ pkgRates, reload }) {
  const [cost, setCost] = useState('');
  const [from, setFrom] = useState(todayStr());
  const current = rateOn(pkgRates, todayStr());

  async function save() {
    const c = Number(cost);
    if (!(c >= 0) || cost === '' || !from) { alert('Enter the new cost and the start date.'); return; }
    const { error } = await supabase.from('packaging_rates').upsert({ effective_from: from, cost: c }, { onConflict: 'effective_from' });
    if (error) { alert('Could not save. Did you run the packaging_rates SQL in Supabase yet? ' + error.message); return; }
    setCost('');
    await reload();
  }
  async function remove(id) {
    if (!confirm('Remove this packaging cost? Orders from that date go back to the previous cost.')) return;
    const { error } = await supabase.from('packaging_rates').delete().eq('id', id);
    if (error) { alert('Could not remove: ' + error.message); return; }
    await reload();
  }

  return (
    <div className="panel">
      <h2>Packaging cost per order <small>now {money(current)} &middot; a new cost only applies to orders placed from its start date - older orders keep their old cost</small></h2>
      <div className="newweek-grid">
        <div className="field"><label>New cost per order $</label><input type="number" step="0.01" value={cost} onChange={e => setCost(e.target.value)} /></div>
        <div className="field"><label>Applies to orders placed from</label><input type="date" value={from} onChange={e => setFrom(e.target.value)} /></div>
        <button className="btn gold" onClick={save}>Set packaging cost</button>
      </div>
      <table className="tbl" style={{ marginTop: 10 }}>
        <thead><tr><th>From</th><th>Cost per order</th><th></th></tr></thead>
        <tbody>
          <tr><td>Before the first date below (original)</td><td>{money(1)}</td><td></td></tr>
          {pkgRates.map(r => (
            <tr key={r.id}><td>{r.effective_from}</td><td>{money(r.cost)}</td><td><button className="btn ghost2" onClick={() => remove(r.id)}>Remove</button></td></tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Products({ products, pkgRates, reload }) {
  const [editing, setEditing] = useState({}); // id -> {price, cost}
  const [adding, setAdding] = useState(false);
  const [newP, setNewP] = useState({ name: '', variant: '', price: '', cost: '' });

  function startEdit(p) { setEditing(e => ({ ...e, [p.id]: { price: p.price, cost: p.cost } })); }

  async function saveEdit(id) {
    const v = editing[id];
    const { error } = await supabase.from('products').update({ price: Number(v.price), cost: Number(v.cost) }).eq('id', id);
    if (error) { alert('Could not save: ' + error.message); return; }
    setEditing(e => { const c = { ...e }; delete c[id]; return c; });
    await reload();
  }

  async function deleteProduct(id) {
    if (!confirm('Delete this product? Past weeks that used it keep their numbers (snapshot), but you will not be able to log new sales of it.')) return;
    await supabase.from('products').delete().eq('id', id);
    await reload();
  }

  async function addProduct() {
    if (!newP.name) return;
    const { error } = await supabase.from('products').insert({
      name: newP.name, variant: newP.variant, price: Number(newP.price) || 0, cost: Number(newP.cost) || 0,
    });
    if (error) { alert('Could not add: ' + error.message); return; }
    setAdding(false); setNewP({ name: '', variant: '', price: '', cost: '' });
    await reload();
  }

  return (
    <>
    <PackagingCost pkgRates={pkgRates} reload={reload} />
    <div className="panel">
      <h2>Products <small>edit price/cost anytime - only future weeks use the new numbers, past weeks stay locked</small></h2>
      <table className="tbl">
        <thead><tr><th>Product</th><th>Price</th><th>Cost</th><th>Margin</th><th></th></tr></thead>
        <tbody>
          {products.map(p => {
            const isEd = editing[p.id];
            const margin = p.price > 0 ? ((p.price - p.cost) / p.price * 100) : 0;
            return (
              <tr key={p.id}>
                <td>{p.name}{p.variant ? <span className="mini"> - {p.variant}</span> : null}</td>
                {isEd ? (
                  <>
                    <td className="prod-row-edit"><input type="number" step="0.01" value={isEd.price} onChange={e => setEditing(s => ({ ...s, [p.id]: { ...s[p.id], price: e.target.value } }))} /></td>
                    <td className="prod-row-edit"><input type="number" step="0.01" value={isEd.cost} onChange={e => setEditing(s => ({ ...s, [p.id]: { ...s[p.id], cost: e.target.value } }))} /></td>
                    <td>{margin.toFixed(0)}%</td>
                    <td><button className="btn gold" style={{ padding: '4px 10px', fontSize: 11 }} onClick={() => saveEdit(p.id)}>Save</button></td>
                  </>
                ) : (
                  <>
                    <td>{money(p.price)}</td><td>{money(p.cost)}</td>
                    <td className={margin < 30 ? 'neg' : ''}>{margin.toFixed(0)}%</td>
                    <td>
                      <button className="expand" onClick={() => startEdit(p)}>Edit</button>
                      <button className="del" onClick={() => deleteProduct(p.id)}>✕</button>
                    </td>
                  </>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
      {!adding && <div style={{ marginTop: 14 }}><button className="btn gold" onClick={() => setAdding(true)}>+ Add product</button></div>}
      {adding && (
        <div className="newweek-grid" style={{ marginTop: 14 }}>
          <div className="field"><label>Name</label><input value={newP.name} onChange={e => setNewP(s => ({ ...s, name: e.target.value }))} /></div>
          <div className="field"><label>Variant (optional)</label><input value={newP.variant} onChange={e => setNewP(s => ({ ...s, variant: e.target.value }))} /></div>
          <div className="field"><label>Price $</label><input type="number" step="0.01" value={newP.price} onChange={e => setNewP(s => ({ ...s, price: e.target.value }))} /></div>
          <div className="field"><label>Cost $</label><input type="number" step="0.01" value={newP.cost} onChange={e => setNewP(s => ({ ...s, cost: e.target.value }))} /></div>
          <button className="btn gold" onClick={addProduct}>Add</button>
          <button className="btn ghost2" onClick={() => setAdding(false)}>Cancel</button>
        </div>
      )}
    </div>
    </>
  );
}

function Ads({ ads, legacy, reload }) {
  const [metaAmount, setMetaAmount] = useState('');
  const [tiktokAmount, setTiktokAmount] = useState('');
  const [otherAmount, setOtherAmount] = useState('');
  const [date, setDate] = useState(todayStr());
  const [editing, setEditing] = useState({}); // id -> {ad_date, label, amount}

  async function addAd() {
    const meta = Number(metaAmount) || 0, tiktok = Number(tiktokAmount) || 0, other = Number(otherAmount) || 0;
    const total = meta + tiktok + other;
    if (total <= 0) return;
    const parts = [];
    if (meta) parts.push(`Meta $${meta.toFixed(2)}`);
    if (tiktok) parts.push(`TikTok $${tiktok.toFixed(2)}`);
    if (other) parts.push(`Other $${other.toFixed(2)}`);
    const { error } = await supabase.from('ads').insert({
      label: parts.join(' + '), amount: total, platform: 'Combined', ad_date: date, ad_date_to: date,
    });
    if (error) { alert('Could not add: ' + error.message); return; }
    setMetaAmount(''); setTiktokAmount(''); setOtherAmount('');
    await reload();
  }
  async function deleteAd(id) {
    if (!confirm('Delete this ad entry? This cannot be undone.')) return;
    await supabase.from('ads').delete().eq('id', id);
    await reload();
  }
  function startEdit(a) {
    setEditing(e => ({ ...e, [a.id]: { ad_date: a.ad_date, label: a.label, amount: a.amount } }));
  }
  async function saveEdit(id) {
    const v = editing[id];
    const { error } = await supabase.from('ads').update({
      ad_date: v.ad_date, label: v.label, amount: Number(v.amount) || 0, ad_date_to: v.ad_date,
    }).eq('id', id);
    if (error) { alert('Could not save: ' + error.message); return; }
    setEditing(e => { const c = { ...e }; delete c[id]; return c; });
    await reload();
  }

  return (
    <div className="panel">
      <h2>Ads <small>one row per day - Meta and TikTok combined into one total</small></h2>
      <div className="newweek-grid" style={{ marginTop: 6, marginBottom: 4, gridTemplateColumns: '1fr 1fr 1fr 1fr auto' }}>
        <div className="field"><label>Date</label><input type="date" value={date} onChange={e => setDate(e.target.value)} /></div>
        <div className="field"><label>Meta $</label><input type="number" step="0.01" value={metaAmount} onChange={e => setMetaAmount(e.target.value)} /></div>
        <div className="field"><label>TikTok $</label><input type="number" step="0.01" value={tiktokAmount} onChange={e => setTiktokAmount(e.target.value)} /></div>
        <div className="field"><label>Other $</label><input type="number" step="0.01" value={otherAmount} onChange={e => setOtherAmount(e.target.value)} /></div>
        <button className="btn gold" onClick={addAd}>Add</button>
      </div>
      <div className="note" style={{ marginBottom: 16 }}>Leave a field blank/0 if you didn't spend there that day. One combined total gets saved for the date.</div>
      <table className="tbl">
        <thead><tr><th>Date</th><th>Breakdown</th><th>Total</th><th></th></tr></thead>
        <tbody>
          {legacy.filter(b => b.ads).map(b => (
            <tr key={'lg' + b.id} style={{ opacity: .65 }}><td>{b.label} <span className="mini">(legacy)</span></td><td>-</td><td>{money(b.ads)}</td><td></td></tr>
          ))}
          {ads.map(a => {
            const ed = editing[a.id];
            return ed ? (
              <tr key={a.id}>
                <td><input type="date" value={ed.ad_date} onChange={e => setEditing(s => ({ ...s, [a.id]: { ...s[a.id], ad_date: e.target.value } }))} style={{ minWidth: 130 }} /></td>
                <td><input value={ed.label} onChange={e => setEditing(s => ({ ...s, [a.id]: { ...s[a.id], label: e.target.value } }))} style={{ width: '100%' }} /></td>
                <td><input type="number" step="0.01" value={ed.amount} onChange={e => setEditing(s => ({ ...s, [a.id]: { ...s[a.id], amount: e.target.value } }))} style={{ width: 80 }} /></td>
                <td>
                  <button className="btn gold" style={{ padding: '4px 10px', fontSize: 11 }} onClick={() => saveEdit(a.id)}>Save</button>
                  <button className="expand" onClick={() => setEditing(e => { const c = { ...e }; delete c[a.id]; return c; })}>Cancel</button>
                </td>
              </tr>
            ) : (
              <tr key={a.id}>
                <td>{a.ad_date}</td><td className="mini">{a.label}</td><td>{money(a.amount)}</td>
                <td>
                  <button className="expand" onClick={() => startEdit(a)}>Edit</button>
                  <button className="del" onClick={() => deleteAd(a.id)}>✕</button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Performance({ orders, ads, products, pkgRates }) {
  const earliest = orders.length ? orders.map(o => o.placed_at).reduce((a, b) => (a < b ? a : b)) : todayStr();
  const [from, setFrom] = useState(earliest);
  const [to, setTo] = useState(todayStr());
  const [showOrders, setShowOrders] = useState(false);
  const [allOrders, setAllOrders] = useState(null);
  const [loadingAll, setLoadingAll] = useState(false);
  const [allErr, setAllErr] = useState('');
  const [excludedCount, setExcludedCount] = useState(0);
  const [heldCount, setHeldCount] = useState(0);

  const filteredAds = ads.filter(a => a.ad_date >= from && a.ad_date <= to);
  const adSpend = filteredAds.reduce((s, a) => s + Number(a.amount), 0);

  function matchProduct(title, variant) {
    const t = (title || '').trim().toLowerCase();
    const v = (variant || '').trim().toLowerCase();
    let hit = products.find(p => p.name.trim().toLowerCase() === t && (p.variant || '').trim().toLowerCase() === v);
    if (hit) return hit;
    hit = products.find(p => p.name.trim().toLowerCase() === t);
    if (hit) return hit;
    hit = products.find(p => t.includes(p.name.trim().toLowerCase()) || p.name.trim().toLowerCase().includes(t));
    return hit || null;
  }

  useEffect(() => {
    loadAllOrders();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [from, to]);

  async function loadAllOrders() {
    setLoadingAll(true); setAllErr(''); setAllOrders(null);
    try {
      const res = await fetch('/api/shopify-orders-range', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fromDate: from, toDate: to }),
      });
      const data = await res.json();
      if (data.error) { setAllErr(data.error); setLoadingAll(false); return; }

      const loggedMap = {};
      orders.forEach(o => { loggedMap[o.order_name] = o; });

      let ignored = 0;
      let held = 0;
      const classified = [];
      data.orders.forEach(o => {
        const logged = loggedMap[o.name];
        // A cancelled / voided order that was never saved on a paper is not a sale - leave it out completely.
        const isCancelled = !!o.cancelledAt || o.financialStatus === 'voided' || o.financialStatus === 'refunded';
        if (isCancelled && !logged) { ignored++; return; }
        // Paid but not shipped yet = money you already hold (e.g. Whish). Not pending, not collected - leave it out.
        const isPaid = o.financialStatus === 'paid' || o.financialStatus === 'partially_refunded';
        if (!logged && o.fulfillmentStatus !== 'fulfilled' && isPaid) { held++; return; }

        let capital = 0;
        (o.lineItems || []).forEach(li => {
          const p = matchProduct(li.title, li.variant);
          if (p) capital += li.quantity * p.cost;
        });
        // Estimated delivery fee for orders not saved yet: The Net charges $4.44, Topspeed ~$3.50. Picked from the order's shipping method.
        const estFee = /net/i.test(o.shippingMethod || '') ? 4.44 : 3.5;
        let status, fee, isReal, reason = '';
        if (logged && logged.kind === 'prepaid') { status = 'Collected - Prepaid'; fee = 0; isReal = true; capital = Number(logged.capital); }
        else if (logged) { status = logged.kind === 'thenet' ? 'Collected - The Net' : 'Collected - Topspeed'; fee = Number(logged.fee || 0); isReal = true; capital = Number(logged.capital); }
        else if (o.fulfillmentStatus !== 'fulfilled') { status = 'Pending'; reason = 'not shipped yet, unpaid'; fee = estFee; isReal = false; }
        else if (['pending', 'authorized', 'partially_paid'].includes(o.financialStatus)) { status = 'Pending'; reason = 'shipped, awaiting payment'; fee = estFee; isReal = false; }
        else { status = 'Paid - not saved yet'; reason = 'paid in Shopify, not on a saved paper'; fee = estFee; isReal = false; }
        classified.push({ ...o, status, reason, capital, fee, isReal });
      });
      setExcludedCount(ignored);
      setHeldCount(held);
      setAllOrders(classified);
    } catch (err) {
      setAllErr(err.message);
    }
    setLoadingAll(false);
  }

  const pending = allOrders ? allOrders.filter(o => o.status === 'Pending') : [];
  const collected = allOrders ? allOrders.filter(o => o.status !== 'Pending') : [];
  const collectedValue = collected.reduce((s, o) => s + o.total, 0);
  const pendingValue = pending.reduce((s, o) => s + o.total, 0);
  const totalOrderValue = allOrders ? allOrders.reduce((s, o) => s + o.total, 0) : 0;
  const totalCapital = allOrders ? allOrders.reduce((s, o) => s + o.capital, 0) : 0;
  const totalFees = allOrders ? allOrders.reduce((s, o) => s + o.fee, 0) : 0;
  const packaging = allOrders ? allOrders.reduce((s, o) => s + rateOn(pkgRates, o.placedAt), 0) : 0;
  const netRevenue = totalOrderValue - totalFees;
  const estimatedProfit = netRevenue - totalCapital - packaging - adSpend;
  const collectedCount = allOrders ? allOrders.filter(o => o.isReal).length : 0;
  const notSavedCount = allOrders ? allOrders.filter(o => o.status === 'Paid - not saved yet').length : 0;

  // Same quick ranges as Meta Ads. Like Meta, "Last 7 / 28 days" end YESTERDAY (they don't include today).
  const presets = [
    { k: 'Today', f: localDate(0), t: localDate(0) },
    { k: 'Yesterday', f: localDate(1), t: localDate(1) },
    { k: 'Last 7 days', f: localDate(7), t: localDate(1) },
    { k: 'Last 28 days', f: localDate(28), t: localDate(1) },
    { k: 'All time', f: earliest, t: localDate(0) },
  ];

  return (
    <>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
        {presets.map(p => (
          <button key={p.k} className={`btn ${from === p.f && to === p.t ? 'gold' : 'ghost2'}`}
            style={{ padding: '6px 12px', fontSize: 12 }}
            onClick={() => { setFrom(p.f); setTo(p.t); }}>{p.k}</button>
        ))}
      </div>
      <div className="daterange">
        <div className="field"><label>Orders placed from</label><input type="date" value={from} onChange={e => setFrom(e.target.value)} style={{ border: '2px solid var(--gold)' }} /></div>
        <div className="field"><label>to</label><input type="date" value={to} onChange={e => setTo(e.target.value)} style={{ border: '2px solid var(--gold)' }} /></div>
        <div className="mini" style={{ paddingBottom: 9 }}>By the date each order was PLACED. Pending = not shipped and unpaid, or shipped and awaiting payment. Cancelled orders and paid-but-not-shipped orders are not counted.</div>
      </div>

      {loadingAll && <div className="loading">Checking Shopify...</div>}
      {allErr && <div className="flag">{allErr}</div>}

      {allOrders && (
        <>
          <div className="kpis">
            <div className="kpi accent"><div className="lbl">Total order value</div><div className="val">{money(totalOrderValue)}</div></div>
            <div className="kpi good"><div className="lbl">Collected ({collected.length})</div><div className="val">{money(collectedValue)}</div></div>
            <div className="kpi warn"><div className="lbl">Pending ({pending.length})</div><div className="val">{money(pendingValue)}</div></div>
            <div className="kpi warn"><div className="lbl">Ad spend, these days</div><div className="val">{money(adSpend)}</div></div>
            <div className={`kpi ${estimatedProfit >= 0 ? 'good' : 'bad'}`}><div className="lbl">Real profit here</div><div className="val">{money(estimatedProfit)}</div></div>
          </div>

          <div className="panel">
            <h2>Full picture, this window <small>{allOrders.length} orders - {collectedCount} confirmed, {notSavedCount} paid but not saved in Weeks, {pending.length} pending{excludedCount ? `, ${excludedCount} cancelled ignored` : ''}{heldCount ? `, ${heldCount} paid-not-shipped ignored` : ''}</small></h2>
            <table className="tbl">
              <tbody>
                <tr><td>Gross order value (all orders)</td><td>{money(totalOrderValue)}</td></tr>
                <tr><td>Delivery fees (real where collected; estimated for pending: $4.44 The Net, ~$3.50 Topspeed)</td><td className="neg">-{money(totalFees)}</td></tr>
                <tr><td><b>Net revenue</b></td><td><b>{money(netRevenue)}</b></td></tr>
                <tr><td>&nbsp;</td><td></td></tr>
                <tr><td>Product capital (real, from actual products sold)</td><td className="neg">-{money(totalCapital)}</td></tr>
                <tr><td>Packaging ({allOrders.length} x $1)</td><td className="neg">-{money(packaging)}</td></tr>
                <tr><td>Ad spend</td><td className="neg">-{money(adSpend)}</td></tr>
                <tr><td><b>REAL PROFIT</b></td><td><b>{money(estimatedProfit)}</b></td></tr>
              </tbody>
            </table>
            <div className="note" style={{ marginTop: 10 }}>
              Capital is exact for every order - real products, real costs. The delivery fee is an estimate ($4.44/order if shipped with The Net, ~$3.50 with Topspeed) for the {pending.length + notSavedCount} orders not yet saved from a paper. Cancelled orders, and paid orders that haven't shipped yet, are not counted at all.
            </div>
          </div>
        </>
      )}

      <div className="panel">
        <h2>Orders <small>{allOrders ? `${allOrders.length} total` : ''}</small></h2>
        {!showOrders ? (
          <button className="btn ghost2" onClick={() => setShowOrders(true)} disabled={!allOrders}>Show all orders</button>
        ) : (
          <>
            <table className="tbl">
              <thead><tr><th>Order</th><th>Placed</th><th>Total</th><th>Capital</th><th>Status</th></tr></thead>
              <tbody>
                {allOrders && [...allOrders].sort((a, b) => (a.status === 'Pending' ? -1 : 1) - (b.status === 'Pending' ? -1 : 1)).map(o => (
                  <tr key={o.name}>
                    <td>{o.name}</td><td>{o.placedAt}</td><td>{money(o.total)}</td><td>{money(o.capital)}</td>
                    <td style={{ color: o.status === 'Pending' ? 'var(--bad)' : o.status === 'Paid - not saved yet' ? 'var(--warn)' : 'var(--good)', fontWeight: 700 }}>{o.status}{o.reason ? <span className="mini" style={{ display: 'block', fontWeight: 400 }}>{o.reason}</span> : null}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <button className="btn ghost2" style={{ marginTop: 10 }} onClick={() => setShowOrders(false)}>Hide</button>
          </>
        )}
      </div>

      <div className="panel">
        <h2>Ad spend, this window <small>{filteredAds.length} days logged</small></h2>
        <table className="tbl">
          <tbody>
            {filteredAds.length === 0 && <tr><td colSpan={2} className="mini">No ads logged for this window.</td></tr>}
            {filteredAds.map(a => (
              <tr key={a.id}><td>{a.ad_date} <span className="mini">({a.label})</span></td><td>{money(a.amount)}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function Settings({ settings, reload }) {
  const [form, setForm] = useState(settings);
  useEffect(() => setForm(settings), [settings]);

  async function save() {
    const { error } = await supabase.from('settings').update({
      bank: Number(form.bank) || 0,
    }).eq('id', 1);
    if (error) { alert('Could not save: ' + error.message); return; }
    await reload();
  }

  return (
    <div className="panel">
      <h2>Bank</h2>
      <div className="settings-grid" style={{ gridTemplateColumns: '1fr' }}>
        <div className="field"><label>Real bank balance</label><input type="number" step="0.01" value={form.bank} onChange={e => setForm(s => ({ ...s, bank: e.target.value }))} /></div>
      </div>
      <div style={{ marginTop: 16 }}><button className="btn gold" onClick={save}>Save</button></div>
      <div className="note">Employee wages, stock purchases, and other expenses now live in the Funds tab.</div>
    </div>
  );
}
