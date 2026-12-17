// A hidden window wakes the parked session mirror of the host that raised agent attention, and only
// that host's: as background traffic, never a wake of an idle host, even right after a click (#70636).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const visibility = vi.hoisted(() => ({ visible: true, listeners: new Set<() => void>() }))
vi.mock('@/lib/window-activity/window-park-visibility', () => ({
  WINDOW_HIDE_PARK_GRACE_MS: 500,
  getWindowParkVisible: () => visibility.visible,
  subscribeWindowParkVisibility: (onChange: () => void) => {
    visibility.listeners.add(onChange)
    return () => visibility.listeners.delete(onChange)
  }
}))
// A person just clicked: an ordinary stream opened now would carry their wake.
vi.mock('../../rpc/calls/runtime-rpc-background-read', () => ({
  hasRecentUserGestureFor: () => true
}))
const loadInitial = vi.hoisted(() => vi.fn())
vi.mock('../inventory/load-initial', () => ({ loadInitialWebSessionTabs: loadInitial }))

const { installGlobalSessionTabsSubscriptions } = await import('./global-session-subscription')
const { wakeSessionMirrorsForAgentAttention } = await import('./session-mirror-attention-wake')

type SubscribeArgs = { selector: string; background?: boolean; wake?: boolean }
const opened: SubscribeArgs[] = []
const closed: string[] = []
const subscribe = vi.fn(async (args: SubscribeArgs) => {
  opened.push(args)
  return { unsubscribe: () => closed.push(args.selector) }
})

function setVisible(visible: boolean): void {
  visibility.visible = visible
  for (const listener of visibility.listeners) {
    listener()
  }
}

function install() {
  const ref = <T>(current: T) => ({ current })
  return installGlobalSessionTabsSubscriptions({
    runtimeSessionMirrorEnvironmentKey: [
      'env-a\u0001\u00011\u00017',
      'env-b\u0001\u00011\u00019'
    ].join('\u0000'),
    workspaceSessionReady: true,
    refs: {
      activeRuntimeEnvironmentId: ref<string | null>(null),
      activeRuntimeWorktreeKey: ref<string | null>(null),
      visibilityResumeOmissions: ref(new Map()),
      snapshotReceipt: ref(() => {}),
      snapshotApply: ref(() => true),
      snapshotAccepted: ref(() => {}),
      ownerRevisions: ref(new Map())
    }
  })
}

describe('global session mirror attention wake', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    visibility.visible = true
    visibility.listeners.clear()
    opened.length = 0
    closed.length = 0
    loadInitial.mockClear()
    vi.stubGlobal('window', { api: { runtimeEnvironments: { subscribe } } })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('opens and closes only the raising host, in the background and without a wake', async () => {
    const dispose = install()!
    await vi.advanceTimersByTimeAsync(0)
    expect(opened.map((args) => args.selector)).toEqual(['env-a', 'env-b'])
    setVisible(false)
    await vi.advanceTimersByTimeAsync(500)
    expect(closed.sort()).toEqual(['env-a', 'env-b'])
    opened.length = 0
    closed.length = 0
    loadInitial.mockClear()

    wakeSessionMirrorsForAgentAttention('env-a', 'repo::/worktree')
    await vi.advanceTimersByTimeAsync(0)
    expect(opened).toHaveLength(1)
    expect(opened[0]).toMatchObject({ selector: 'env-a', background: true })
    expect(opened[0]).not.toHaveProperty('wake')
    expect(loadInitial).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(10_000)
    expect(closed).toEqual(['env-a'])
    expect(opened.map((args) => args.selector)).toEqual(['env-a'])

    // A host this window does not mirror wakes nothing.
    wakeSessionMirrorsForAgentAttention('env-other', 'repo::/worktree')
    await vi.advanceTimersByTimeAsync(0)
    expect(opened).toHaveLength(1)
    dispose()
  })
})
