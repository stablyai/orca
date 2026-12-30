import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { SleepingAgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-resume'
import type { RuntimeMobileSessionTerminalClientTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { toWebTerminalSurfaceTabId } from '#shared/workspace-layout/terminal-surface-id'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import { setFrameDrawnServerWorkspaces } from '../frame-drawn/frame-drawn-server-workspace-set'
import { applyWebSessionTabsSnapshot } from '../snapshots/snapshot-api'
import { resetMirroredTerminalTabsForTests } from '../terminal-handles/mirrored-terminal-tab-index'
import {
  ENV,
  LEAF_ID,
  makeSnapshot,
  NOW,
  resetWebSessionTabsSyncTestState,
  WT
} from '../testing/web-session-tabs-sync.test-fixture'

const KEPT = toWebTerminalSurfaceTabId('kept')
const GONE = toWebTerminalSurfaceTabId('gone')

function reset(): void {
  setFrameDrawnServerWorkspaces(ENV, new Set())
  resetMirroredTerminalTabsForTests()
  resetWebSessionTabsSyncTestState()
}
beforeEach(reset)
afterEach(reset)

const surface = (parentTabId: string): RuntimeMobileSessionTerminalClientTab => ({
  type: 'terminal',
  id: `${parentTabId}::${LEAF_ID}`,
  title: parentTabId,
  parentTabId,
  leafId: LEAF_ID,
  isActive: parentTabId === 'kept',
  status: 'ready',
  terminal: `term-${parentTabId}`
})

const sleeping = (tabId: string, worktreeId = WT): SleepingAgentSessionRecord => ({
  paneKey: `${tabId}:${LEAF_ID}`,
  tabId,
  worktreeId,
  agent: 'codex',
  providerSession: { key: 'session_id', id: `conversation-${tabId}` },
  prompt: '',
  state: 'done',
  capturedAt: NOW,
  updatedAt: NOW
})

/** A paired client holding a saved session and a host-loss marker for both of the host's tabs. */
function setupClient(goneSavedIn = WT) {
  const store = createTestStore()
  const apply = (snapshot: RuntimeMobileSessionTabsResult): void =>
    store.setState(applyWebSessionTabsSnapshot(store.getState(), snapshot, ENV, NOW))
  apply(makeSnapshot([surface('kept'), surface('gone')]))
  store.setState({
    sleepingAgentSessionsByPaneKey: {
      [`${KEPT}:${LEAF_ID}`]: sleeping(KEPT),
      [`${GONE}:${LEAF_ID}`]: sleeping(GONE, goneSavedIn)
    },
    unverifiedPtyLossTabIds: { [KEPT]: true, [GONE]: true }
  })
  const held = () => ({
    sessions: Object.values(store.getState().sleepingAgentSessionsByPaneKey).map((r) => r.tabId),
    markers: Object.keys(store.getState().unverifiedPtyLossTabIds)
  })
  return { apply, held, store }
}

type ClosedSurface = NonNullable<RuntimeMobileSessionTabsResult['closedTerminalSurfaces']>[number]

/** The frame that drops `gone`, with what the host says of it. */
function dropGoneTab(closed: ClosedSurface[] | undefined, goneSavedIn = WT) {
  const { apply, held } = setupClient(goneSavedIn)
  apply(
    makeSnapshot([surface('kept')], {
      snapshotVersion: 2,
      ...(closed ? { closedTerminalSurfaces: closed } : {})
    })
  )
  return held()
}

describe.each([
  { path: 'mirrored', frameDrawn: false },
  { path: 'frame-drawn', frameDrawn: true }
])('a tab the host drops from a $path workspace', ({ frameDrawn }) => {
  beforeEach(() => {
    if (frameDrawn) {
      setFrameDrawnServerWorkspaces(ENV, new Set([WT]))
    }
  })

  // #40683: the closed tab's saved agent kept its row in the sidebar.
  it.each(['user', 'cleanup'] as const)('loses its saved session on a %s close', (reason) => {
    expect(dropGoneTab([{ parentTabId: 'gone', reason }])).toEqual({
      sessions: [KEPT],
      markers: [KEPT]
    })
  })

  // As closeTab does for an exit: the marker goes with the tab, the agent stays resumable.
  it('keeps its saved session when its process exited', () => {
    expect(dropGoneTab([{ parentTabId: 'gone', reason: 'pty-exit' }])).toEqual({
      sessions: [KEPT, GONE],
      markers: [KEPT]
    })
  })

  it('loses its saved session when the host closes it after its exit', () => {
    const { apply, held } = setupClient()
    const frame = (snapshotVersion: number, reason: ClosedSurface['reason']) =>
      makeSnapshot([surface('kept')], {
        snapshotVersion,
        closedTerminalSurfaces: [{ parentTabId: 'gone', reason }]
      })
    apply(frame(2, 'pty-exit'))
    expect(held().sessions).toEqual([KEPT, GONE])
    apply(frame(3, 'user'))
    expect(held().sessions).toEqual([KEPT])
  })

  it.each([
    ['a reason this build does not know', '{"parentTabId":"gone","reason":"archived"}'],
    ['no reason', '{"parentTabId":"gone"}']
  ])('keeps its saved session for a record with %s', (_case, json) => {
    const record: ClosedSurface = JSON.parse(json)
    expect(dropGoneTab([record]).sessions).toEqual([KEPT, GONE])
  })

  it('retires the saved session when another workspace holds the same tab id', () => {
    const { apply, held, store } = setupClient()
    const tabsByWorktree = store.getState().tabsByWorktree
    store.setState({
      tabsByWorktree: {
        ...tabsByWorktree,
        'repo::/other-worktree': tabsByWorktree[WT]?.filter((tab) => tab.id === GONE)
      }
    })
    apply(
      makeSnapshot([surface('kept')], {
        snapshotVersion: 2,
        closedTerminalSurfaces: [{ parentTabId: 'gone', reason: 'user' }]
      })
    )
    expect(held()).toEqual({ sessions: [KEPT], markers: [KEPT, GONE] })
  })

  it('keeps a session another workspace saved under the same tab id', () => {
    const closed: ClosedSurface[] = [{ parentTabId: 'gone', reason: 'user' }]
    expect(dropGoneTab(closed, 'repo::/other-worktree').sessions).toEqual([KEPT, GONE])
  })

  it('keeps its saved session when the host only omits it', () => {
    expect(dropGoneTab(undefined).sessions).toEqual([KEPT, GONE])
  })
})
