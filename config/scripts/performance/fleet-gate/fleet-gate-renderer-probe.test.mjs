import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import { installMainProbeIn, resetMainProbe, snapshotMainProbe } from './fleet-gate-main-probe.mjs'
import { compareRuns, formatTable, METRICS, windowMetrics } from './fleet-gate-report.mjs'
import { locateStoreNotifications } from './fleet-gate-store-notify.mjs'

// Zustand factory from an Oxc-minified renderer chunk. The callback shadows the listener set name.
const rendererChunk =
  'var r=e=>{let t,n=new Set,r=(e,r)=>{let i=typeof e==`function`?e(t):e;if(!Object.is(i,t)){let e=t;t=r??(typeof i!=`object`||!i)?i:Object.assign({},t,i),n.forEach(n=>n(t,e))}},i=()=>t,a={setState:r,getState:i,getInitialState:()=>o,subscribe:e=>(n.add(e),()=>n.delete(e))},o=t=e(r,i,a);return a};'

describe('fleet gate store probe', () => {
  it('locates the publication call in a short minified renderer chunk', () => {
    const call = 'n.forEach(n=>n(t,e))'
    const start = rendererChunk.indexOf(call)
    expect(locateStoreNotifications(rendererChunk)).toEqual([
      { start, end: start + call.length, listeners: 'n', next: 't', previous: 'e' }
    ])
  })

  it('follows the store setter when the merge and callback are emitted differently', () => {
    const source = `
      const unrelated = (listeners, state, prev) => listeners.forEach(fn => fn(state, prev));
      function createStore() {
        const subscribers = new Set();
        let current;
        const setState = (patch) => {
          const old = current;
          current = { ...current, ...patch };
          subscribers.forEach( function (subscriber) { subscriber(current, old); } );
        };
        return { setState, getState: () => current, subscribe: (fn) => subscribers.add(fn) };
      }
    `
    const call = 'subscribers.forEach( function (subscriber) { subscriber(current, old); } )'
    const start = source.indexOf(call)
    expect(locateStoreNotifications(source)).toEqual([
      {
        start,
        end: start + call.length,
        listeners: 'subscribers',
        next: 'current',
        previous: 'old'
      }
    ])
  })

  it.each([0, 1])(
    'skips unavailable store metrics with %i installed breakpoints',
    (breakpoints) => {
      const metrics = Object.fromEntries(
        METRICS.map(({ key, store }) => [key, store ? Number.NaN : 1])
      )
      const runs = [
        {
          arm: 'old',
          storeBreakpoints: breakpoints,
          storeMeasured: false,
          windows: { streaming: { metrics } }
        },
        {
          arm: 'new',
          storeBreakpoints: 1,
          storeMeasured: true,
          windows: {
            streaming: {
              metrics: { ...metrics, pubsPerSec: 20, noopPubsPerSec: 0, wakeupsPerSec: 400 }
            }
          }
        }
      ]
      const report = () => formatTable({ rows: compareRuns(runs, ['streaming']), notes: [] })
      expect(report().result).toBe('PASS')
      expect(report().text).toContain('not measured')

      metrics.rendererHeapMb = Number.NaN
      expect(report().result).toBe('INCOMPLETE')
    }
  )

  it('gates idle combined main+backend CPU at base +0.5% only on the idle window', () => {
    const baseMetrics = Object.fromEntries(METRICS.map(({ key }) => [key, 1]))
    const makeRuns = (oldCpu, newCpu) => [
      {
        arm: 'old',
        storeMeasured: true,
        windows: {
          idle: { metrics: { ...baseMetrics, mainBackendCpuPct: oldCpu } },
          streaming: { metrics: { ...baseMetrics, mainBackendCpuPct: 1 } }
        }
      },
      {
        arm: 'new',
        storeMeasured: true,
        windows: {
          idle: { metrics: { ...baseMetrics, mainBackendCpuPct: newCpu } },
          streaming: { metrics: { ...baseMetrics, mainBackendCpuPct: 50 } }
        }
      }
    ]

    const withinBudget = formatTable({
      rows: compareRuns(makeRuns(1, 1.5), ['idle', 'streaming']),
      notes: []
    })
    expect(withinBudget.result).toBe('PASS')

    const overBudget = formatTable({
      rows: compareRuns(makeRuns(1, 1.6), ['idle', 'streaming']),
      notes: []
    })
    expect(overBudget.result).toBe('FAIL')
    expect(overBudget.text).toContain('idle main+backend CPU %')

    const exitedBackend = formatTable({
      rows: compareRuns(makeRuns(1, Number.NaN), ['idle', 'streaming']),
      notes: []
    })
    expect(exitedBackend.result).toBe('INCOMPLETE')
  })

  it('invalidates idle CPU as INCOMPLETE when a backend spawns and exits mid-window', async () => {
    const app = Object.assign(new EventEmitter(), { getAppMetrics: () => [] })
    const ipcMain = { _invokeHandlers: new Map() }
    const webContents = { getAllWebContents: () => [] }
    const electronApp = { evaluate: (fn) => Promise.resolve(fn({ app, ipcMain, webContents })) }
    delete globalThis.__fleetGateMain
    try {
      await installMainProbeIn(electronApp)
      await resetMainProbe(electronApp)
      // Backend spawns and exits strictly between reset() and snapshot() (absent from both inventories).
      app.emit(
        'child-process-gone',
        {},
        { type: 'Utility', serviceName: 'Orca backend', reason: 'clean-exit' }
      )
      const snap = await snapshotMainProbe(electronApp)
      expect(snap.backendExitedMidWindow).toBe(true)
      expect(Number.isNaN(snap.mainBackendCpuPct)).toBe(true)

      const baseMetrics = Object.fromEntries(METRICS.map(({ key }) => [key, 1]))
      const newIdleMetrics = windowMetrics(
        snap,
        { pubs: 0, noop: 0, wakeups: 0, longMs: 0, heapUsedMb: 1 },
        60_000
      )
      const report = formatTable({
        rows: compareRuns(
          [
            { arm: 'old', storeMeasured: true, windows: { idle: { metrics: baseMetrics } } },
            { arm: 'new', storeMeasured: true, windows: { idle: { metrics: newIdleMetrics } } }
          ],
          ['idle']
        ),
        notes: []
      })
      expect(report.result).toBe('INCOMPLETE')
    } finally {
      delete globalThis.__fleetGateMain
    }
  })
})
