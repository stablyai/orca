import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Perf contract for #51262: the arrival watch's work grows with the rows a write changed, never
// with every pane; it does nothing while hidden and unsubscribes once nothing is pending.
type Row = { agentType: string }
type FakeStatuses = {
  size: number
  entries: () => IterableIterator<[string, Row]>
  get: (key: string) => Row | undefined
  has: (key: string) => boolean
  projection: { pendingChangedKeys: () => ReadonlySet<string> | null }
}
type FakeState = {
  tabsByWorktree: Record<string, { id: string; launchAgent?: string }[]>
  agentStatusByPaneKey: FakeStatuses
  paneForegroundAgentByPaneKey: Record<string, { agent: string }>
  settings: object
  localDetectedAgentIdsByContext: object
}

const store = vi.hoisted(() => {
  let state: FakeState | null = null
  let visibilityListener: (() => void) | null = null
  const listeners = new Set<(next: FakeState, previous: FakeState) => void>()
  return {
    rowVisits: 0,
    tabReads: 0,
    visible: true,
    setVisibilityListener(listener: (() => void) | null) {
      visibilityListener = listener
    },
    showWindow() {
      this.visible = true
      visibilityListener?.()
    },
    listenerCount: () => listeners.size,
    getState: () => state!,
    setState(next: FakeState) {
      const previous = state!
      state = next
      for (const listener of Array.from(listeners)) {
        listener(next, previous)
      }
    },
    reset(next: FakeState) {
      state = next
      listeners.clear()
    },
    subscribe(listener: (next: FakeState, previous: FakeState) => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  }
})

vi.mock('@/store/index', () => ({
  useAppStore: { getState: store.getState, subscribe: store.subscribe }
}))
vi.mock('@/lib/window-activity/window-park-visibility', () => ({
  getWindowParkVisible: () => store.visible,
  subscribeWindowParkVisibility: (listener: () => void) => {
    store.setVisibilityListener(listener)
    return () => store.setVisibilityListener(null)
  }
}))

const { watchAgentTerminalArrivals } = await import('./agent-terminal-arrivals')
const { replaceTabBuckets } = await import('@/store/record-transitions/keyed-record-transitions')

type Tab = { id: string; launchAgent?: string }

/** A plain shell tab whose launch-agent reads are counted. */
function countedTab(id: string): Tab {
  return Object.defineProperty({ id }, 'launchAgent', {
    enumerable: true,
    get: () => {
      store.tabReads++
      return undefined
    }
  })
}

let feedKeys: ReadonlySet<string> | null = new Set()
// One projection across writes, as the real store keeps; each write sets the keys it changed.
const sharedProjection = { pendingChangedKeys: (): ReadonlySet<string> | null => feedKeys }

function feed(changed: ReadonlySet<string> | null): FakeStatuses['projection'] {
  feedKeys = changed
  return sharedProjection
}

/** Every row read through the map counts as one visit, whether iterated or looked up. */
function statuses(rows: Map<string, Row>, changed: ReadonlySet<string> | null): FakeStatuses {
  return {
    size: rows.size,
    *entries() {
      for (const entry of rows) {
        store.rowVisits++
        yield entry
      }
    },
    get: (key) => {
      store.rowVisits++
      return rows.get(key)
    },
    has: (key) => rows.has(key),
    projection: feed(changed)
  }
}

function claudeRows(panes: number): Map<string, Row> {
  return new Map<string, Row>(
    Array.from({ length: panes }, (_, i) => [`tab-${i}:1`, { agentType: 'claude' }])
  )
}

function start(panes: number): Map<string, Row> {
  const rows = claudeRows(panes)
  store.reset({
    tabsByWorktree: { wt: Array.from({ length: panes }, (_, i) => ({ id: `tab-${i}` })) },
    agentStatusByPaneKey: statuses(rows, new Set()),
    paneForegroundAgentByPaneKey: {},
    settings: {},
    localDetectedAgentIdsByContext: {}
  })
  return rows
}

/** One write that adds (or with `remove`, drops) a pane's status row, as the change feed reports it. */
function writeRow(rows: Map<string, Row>, key: string, remove = false): void {
  if (remove) {
    rows.delete(key)
  } else {
    rows.set(key, { agentType: 'claude' })
  }
  store.setState({
    ...store.getState(),
    agentStatusByPaneKey: statuses(new Map(rows), new Set([key]))
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  store.rowVisits = 0
  store.tabReads = 0
  store.visible = true
})
afterEach(() => vi.useRealTimers())

const codexOnly = (): ReadonlySet<string> => new Set(['codex'])

describe('watchAgentTerminalArrivals', () => {
  it('visits exactly one row per changed row: 100 pane starts at 10,000 rows', () => {
    const rows = start(10_000)
    const stop = watchAgentTerminalArrivals(() => {}, codexOnly)
    const afterFirstRead = store.rowVisits
    expect(afterFirstRead).toBe(10_000)
    for (let pane = 0; pane < 100; pane++) {
      writeRow(rows, `new-${pane}:1`)
      vi.advanceTimersByTime(1000)
    }
    stop()
    expect(store.rowVisits - afterFirstRead).toBe(100)
  })

  it('reads one tab per title update, not the whole workspace: 100 updates in a 1,000-tab workspace', () => {
    start(0)
    let tabs: Tab[] = Array.from({ length: 1000 }, (_, i) => countedTab(`tab-${i}`))
    store.setState({ ...store.getState(), tabsByWorktree: replaceTabBuckets({}, [['wt', tabs]]) })
    const stop = watchAgentTerminalArrivals(() => {}, codexOnly)
    const afterFirstRead = store.tabReads
    for (let update = 0; update < 100; update++) {
      const id = `tab-${update}`
      tabs = tabs.map((tab) => (tab.id === id ? countedTab(id) : tab))
      store.setState({
        ...store.getState(),
        tabsByWorktree: replaceTabBuckets(store.getState().tabsByWorktree, [['wt', tabs]])
      })
      vi.advanceTimersByTime(1000)
    }
    stop()
    expect(store.tabReads - afterFirstRead).toBe(100)
  })

  it('visits no rows for in-place status updates', () => {
    const rows = start(500)
    const stop = watchAgentTerminalArrivals(() => {}, codexOnly)
    const afterFirstRead = store.rowVisits
    for (let write = 0; write < 1000; write++) {
      store.setState({ ...store.getState(), agentStatusByPaneKey: statuses(rows, new Set()) })
    }
    vi.advanceTimersByTime(1000)
    stop()
    expect(store.rowVisits).toBe(afterFirstRead)
  })

  it('reads every row once when the change feed cannot name the keys', () => {
    const rows = start(500)
    const stop = watchAgentTerminalArrivals(() => {}, codexOnly)
    const afterFirstRead = store.rowVisits
    rows.set('new:1', { agentType: 'claude' })
    store.setState({ ...store.getState(), agentStatusByPaneKey: statuses(rows, null) })
    vi.advanceTimersByTime(1000)
    stop()
    expect(store.rowVisits - afterFirstRead).toBe(501)
  })

  it('does nothing while hidden and keeps no key for rows that are gone', () => {
    const rows = start(500)
    const stop = watchAgentTerminalArrivals(() => {}, codexOnly)
    const afterFirstRead = store.rowVisits
    store.visible = false
    for (let pane = 0; pane < 1000; pane++) {
      writeRow(rows, `brief-${pane}:1`)
      writeRow(rows, `brief-${pane}:1`, true)
    }
    writeRow(rows, 'kept:1')
    vi.advanceTimersByTime(5000)
    expect(store.rowVisits).toBe(afterFirstRead)
    store.showWindow()
    vi.advanceTimersByTime(1000)
    stop()
    expect(store.rowVisits - afterFirstRead).toBe(1)
  })

  it('unsubscribes and reports idle once every wanted agent has appeared', () => {
    start(500)
    let idle = false
    const seen: string[] = []
    watchAgentTerminalArrivals(
      (agent) => seen.push(agent),
      () => new Set(['claude']),
      () => true,
      () => {
        idle = true
      }
    )
    expect(seen).toEqual(['claude'])
    expect(idle).toBe(true)
    expect(store.listenerCount()).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does no wanted-agent work for writes that touch no arrival source', () => {
    start(500)
    let wantedCalls = 0
    const stop = watchAgentTerminalArrivals(
      () => {},
      () => {
        wantedCalls++
        return new Set(['codex'])
      }
    )
    const afterStart = wantedCalls
    for (let write = 0; write < 1000; write++) {
      store.setState({ ...store.getState() })
    }
    vi.advanceTimersByTime(1000)
    stop()
    expect(wantedCalls).toBe(afterStart)
  })
})
