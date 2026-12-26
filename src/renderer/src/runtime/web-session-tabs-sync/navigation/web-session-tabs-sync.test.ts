import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { toWebTerminalSurfaceTabId } from '../../../../../shared/workspace-layout/terminal-surface-id'
import { structuredAgentSessionTabId } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import {
  clearWebSessionCloseIntent,
  isWebSessionCloseIntentPending,
  recordWebSessionCloseIntent
} from '../closing/web-session-close-intent'
import { recordWebSessionReorderIntent } from './web-session-reorder-intent'
import { LOCAL_STRUCTURED_SESSION_OWNER } from '../../native-chat/local-sessions/local-structured-session-owner'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'

import {
  acceptReplayedWebSessionTabsSnapshot,
  nextReceivedSessionTabsFrame,
  type WebSessionTabsSyncState
} from '../state'
import {
  applyFreshWebSessionTabsSnapshots,
  applyWebSessionTabsSnapshot
} from '../snapshots/snapshot-api'
import { clearWebSessionTabsTrackingForEnvironment } from '../tracking/tracking-lifecycle'
import { resolveHostSessionTabIdForWebSessionTab } from '../identity/tracking-mappings'
import { shouldApplyWebSessionTabsSnapshot } from '../tracking/tracking-decisions'
import {
  recordReceivedWebSessionTabsSnapshot,
  shouldApplyRecoveredWebSessionTabsSnapshot
} from '../tracking/tracking'
import {
  ENV,
  LEAF_ID,
  NOW,
  WT,
  makeSnapshot,
  makeState,
  resetWebSessionTabsSyncTestState
} from '../testing/web-session-tabs-sync.test-fixture'

const HOST_SURFACE_ID = `host-tab-1::${LEAF_ID}`
const SECOND_LEAF_ID = '22222222-2222-4222-8222-222222222222'

function applyFreshWebSessionTabsSnapshot(
  state: WebSessionTabsSyncState,
  snapshot: RuntimeMobileSessionTabsResult,
  environmentId: string,
  now = Date.now()
): WebSessionTabsSyncState | Partial<WebSessionTabsSyncState> {
  return applyFreshWebSessionTabsSnapshots(state, [snapshot], environmentId, now)
}

vi.mock('../../../store/index', () => ({
  useAppStore: {
    setState: vi.fn(),
    // Snapshot receipt reads the held paired-tab closes; none here.
    getState: () => ({})
  }
}))

vi.mock('@/hooks/agent-hook-completion-notifications', () => ({
  observeAgentHookCompletionForNotification: vi.fn()
}))
describe('applyWebSessionTabsSnapshot', () => {
  beforeEach(resetWebSessionTabsSyncTestState)

  it('projects structured agent sessions as native unified tabs', () => {
    const agentTab = {
      type: 'agent-session' as const,
      id: 'agent-session:session-1',
      title: 'Codex Chat',
      sessionId: 'session-1',
      agent: 'codex' as const,
      isActive: true
    }
    const patch = applyWebSessionTabsSnapshot(
      makeState(),
      makeSnapshot([agentTab], {
        activeTabId: agentTab.id,
        activeTabType: 'agent-session',
        tabGroups: [
          {
            id: 'host-group-1',
            activeTabId: agentTab.id,
            tabOrder: [agentTab.id]
          }
        ]
      }),
      ENV,
      NOW
    )

    expect(patch.unifiedTabsByWorktree?.[WT]).toEqual([
      expect.objectContaining({
        id: 'structured-agent-session-session-1',
        entityId: 'session-1',
        contentType: 'agent-session',
        agentSessionAgent: 'codex'
      })
    ])
    expect(patch.activeTabTypeByWorktree?.[WT]).toBe('agent-session')
    expect(
      resolveHostSessionTabIdForWebSessionTab({
        environmentId: ENV,
        worktreeId: WT,
        tabId: 'structured-agent-session-session-1'
      })
    ).toBe(agentTab.id)
  })

  it('mints a first publication under the id the launch draft seed is keyed on', () => {
    // First structured publication must use the draft’s structuredAgentSessionTabId or lose launch context; only previously seen sessions may need collision IDs.
    const agentTab = {
      type: 'agent-session' as const,
      id: 'agent-session:session-seed',
      title: 'Codex Chat',
      sessionId: 'session-seed',
      agent: 'codex' as const,
      isActive: true
    }
    const snapshot = makeSnapshot([agentTab], { activeTabId: agentTab.id })

    expect(
      applyWebSessionTabsSnapshot(makeState(), snapshot, ENV, NOW).unifiedTabsByWorktree?.[WT]
    ).toEqual([expect.objectContaining({ id: structuredAgentSessionTabId('session-seed') })])

    const squatter: Tab = {
      id: structuredAgentSessionTabId('session-seed'),
      entityId: 'other-session',
      groupId: 'host-group-1',
      worktreeId: WT,
      contentType: 'agent-session',
      agentSessionAgent: 'codex',
      label: 'Codex Chat',
      customLabel: null,
      color: null,
      sortOrder: 0,
      createdAt: NOW
    }
    const collided = applyWebSessionTabsSnapshot(
      makeState({
        unifiedTabsByWorktree: { [WT]: [squatter] },
        tabBarOrderByWorktree: { [WT]: [squatter.id] }
      }),
      snapshot,
      ENV,
      NOW
    )
    expect(
      collided.unifiedTabsByWorktree?.[WT]?.find((tab) => tab.entityId === 'session-seed')?.id
    ).not.toBe(structuredAgentSessionTabId('session-seed'))
  })

  it('removes a restored structured tab when the host publishes no structured sessions', () => {
    const structuredTab: Tab = {
      id: 'structured-agent-session-session-1',
      entityId: 'session-1',
      groupId: 'host-group-1',
      worktreeId: WT,
      contentType: 'agent-session',
      agentSessionAgent: 'codex',
      label: 'Codex Chat',
      customLabel: null,
      color: null,
      sortOrder: 0,
      createdAt: NOW
    }
    const patch = applyWebSessionTabsSnapshot(
      makeState({
        activeTabId: structuredTab.id,
        activeTabIdByWorktree: { [WT]: structuredTab.id },
        activeTabType: 'agent-session',
        activeTabTypeByWorktree: { [WT]: 'agent-session' },
        unifiedTabsByWorktree: { [WT]: [structuredTab] },
        tabBarOrderByWorktree: { [WT]: [structuredTab.id] },
        groupsByWorktree: {
          [WT]: [
            {
              id: 'host-group-1',
              worktreeId: WT,
              activeTabId: structuredTab.id,
              tabOrder: [structuredTab.id]
            }
          ]
        }
      }),
      makeSnapshot([], { activeTabType: null }),
      ENV,
      NOW
    )

    expect(patch.unifiedTabsByWorktree?.[WT]).toBeUndefined()
    expect(patch.activeTabTypeByWorktree?.[WT]).toBe('terminal')
  })

  it('ignores stale or duplicate same-epoch snapshots after a newer version was applied', () => {
    const state = makeState()
    const newer = makeSnapshot([], { snapshotVersion: 3, activeTabType: null })
    const older = makeSnapshot([], { snapshotVersion: 2, activeTabType: null })

    const first = applyFreshWebSessionTabsSnapshot(state, newer, ENV, NOW)
    const afterNewer: WebSessionTabsSyncState = { ...state, ...first }
    const second = applyFreshWebSessionTabsSnapshot(afterNewer, older, ENV, NOW)

    expect(second).toBe(afterNewer)
    expect(applyFreshWebSessionTabsSnapshot(afterNewer, newer, ENV, NOW)).toBe(afterNewer)
  })

  it('applies a lower-version snapshot from a different epoch (host restart safety)', () => {
    // Restart resets version under a new epoch while client tracking survives reconnect; gate versions only within the same epoch.
    const before = makeSnapshot([], {
      publicationEpoch: 'epoch-gen-1',
      snapshotVersion: 10,
      activeTabType: null
    })
    const afterRestart = makeSnapshot([], {
      publicationEpoch: 'epoch-gen-2',
      snapshotVersion: 1,
      activeTabType: null
    })

    expect(shouldApplyWebSessionTabsSnapshot(before, ENV)).toBe(true)
    expect(shouldApplyWebSessionTabsSnapshot(afterRestart, ENV)).toBe(true)
    // Same-epoch non-newer frames are still rejected as stale/duplicate.
    const sameEpochOlder = makeSnapshot([], {
      publicationEpoch: 'epoch-gen-2',
      snapshotVersion: 1,
      activeTabType: null
    })
    expect(shouldApplyWebSessionTabsSnapshot(sameEpochOlder, ENV)).toBe(false)
  })

  it('keeps base and headless-merge publications in one freshness lineage', () => {
    const renderer = makeSnapshot([], {
      publicationEpoch: 'renderer:epoch-1',
      snapshotVersion: 14,
      activeTabType: null
    })
    const merged = makeSnapshot([], {
      publicationEpoch: 'renderer:epoch-1:headless-merge:abc123',
      snapshotVersion: 8,
      activeTabType: null
    })
    const refreshedRenderer = makeSnapshot([], {
      publicationEpoch: 'renderer:epoch-1',
      snapshotVersion: 15,
      activeTabType: null
    })

    expect(shouldApplyWebSessionTabsSnapshot(renderer, ENV)).toBe(true)
    expect(shouldApplyWebSessionTabsSnapshot(merged, ENV)).toBe(true)
    // A newer renderer-base revision must apply after a host-side headless merge.
    expect(shouldApplyWebSessionTabsSnapshot(refreshedRenderer, ENV)).toBe(true)
    expect(
      shouldApplyWebSessionTabsSnapshot(
        makeSnapshot([], {
          publicationEpoch: 'renderer:epoch-1',
          snapshotVersion: 7,
          activeTabType: null
        }),
        ENV
      )
    ).toBe(false)
  })

  it('rejects a delayed frame from an epoch superseded by a later restart', () => {
    const beforeRestart = makeSnapshot([], {
      publicationEpoch: 'epoch-before-restart',
      snapshotVersion: 5,
      activeTabType: null
    })
    const pendingRestart = makeSnapshot([], {
      publicationEpoch: 'epoch-pending-restart',
      snapshotVersion: 1,
      activeTabType: null
    })
    const afterRestart = makeSnapshot([], {
      publicationEpoch: 'epoch-after-restart',
      snapshotVersion: 2,
      activeTabType: null
    })

    expect(shouldApplyWebSessionTabsSnapshot(beforeRestart, ENV)).toBe(true)
    expect(shouldApplyWebSessionTabsSnapshot(pendingRestart, ENV)).toBe(true)
    expect(shouldApplyWebSessionTabsSnapshot(afterRestart, ENV)).toBe(true)

    // Queued pending frames must not roll back the ready restart epoch.
    expect(shouldApplyWebSessionTabsSnapshot(pendingRestart, ENV)).toBe(false)
  })

  it('rejects an unseen old epoch when its runtime process was retired', () => {
    const beforeRestart = makeSnapshot([], {
      publicationEpoch: 'epoch-before-runtime-restart',
      snapshotVersion: 7,
      activeTabType: null
    })
    const afterRestart = makeSnapshot([], {
      publicationEpoch: 'epoch-after-runtime-restart',
      snapshotVersion: 1,
      activeTabType: null
    })
    const delayedOldEpoch = makeSnapshot([], {
      publicationEpoch: 'epoch-never-observed-by-this-worktree',
      snapshotVersion: 1,
      activeTabType: null
    })

    expect(shouldApplyWebSessionTabsSnapshot(beforeRestart, ENV, 'runtime-old')).toBe(true)
    expect(shouldApplyWebSessionTabsSnapshot(afterRestart, ENV, 'runtime-new')).toBe(true)
    // Known retired runtime processes cannot return through epochs unseen by this worktree.
    expect(shouldApplyWebSessionTabsSnapshot(delayedOldEpoch, ENV, 'runtime-old')).toBe(false)

    // Teardown clears retired-runtime identity so later connections may reuse IDs.
    clearWebSessionTabsTrackingForEnvironment(ENV)
    expect(shouldApplyWebSessionTabsSnapshot(delayedOldEpoch, ENV, 'runtime-old')).toBe(true)
  })

  // Reject pre-retraction in-flight lists even at higher versions by receivedFrame, not epoch: live publishers reuse epochs and must not be locked out.
  it('keeps a removed worktree fenced against delayed predecessor epochs', () => {
    const beforeRemoval = makeSnapshot([], {
      publicationEpoch: 'epoch-before-removal',
      snapshotVersion: 3,
      activeTabType: null
    })
    const removed = {
      ...makeSnapshot([], {
        publicationEpoch: 'epoch-removed',
        snapshotVersion: 0,
        activeGroupId: null,
        activeTabId: null,
        activeTabType: null
      }),
      removed: true as const
    }

    const beforeFrame = recordReceivedWebSessionTabsSnapshot(ENV, beforeRemoval)
    expect(shouldApplyWebSessionTabsSnapshot(beforeRemoval, ENV)).toBe(true)

    // A list for this worktree reserves its received frame here, before the removal lands.
    const delayedFrame = nextReceivedSessionTabsFrame()
    expect(delayedFrame).toBeGreaterThan(beforeFrame)

    const removedFrame = recordReceivedWebSessionTabsSnapshot(ENV, removed)
    expect(shouldApplyWebSessionTabsSnapshot(removed, ENV)).toBe(true)
    expect(removedFrame).toBeGreaterThan(delayedFrame)

    const delayed = makeSnapshot([], {
      publicationEpoch: 'epoch-before-removal',
      snapshotVersion: 4,
      activeTabType: null
    })
    recordReceivedWebSessionTabsSnapshot(ENV, delayed, delayedFrame, undefined, 'bootstrap')
    expect(shouldApplyRecoveredWebSessionTabsSnapshot(ENV, delayed, delayedFrame)).toBe(false)
    // The composed gate, exactly as every production apply path spells it.
    expect(
      shouldApplyRecoveredWebSessionTabsSnapshot(ENV, delayed, delayedFrame) &&
        shouldApplyWebSessionTabsSnapshot(delayed, ENV)
    ).toBe(false)

    const recreated = makeSnapshot([], {
      publicationEpoch: 'epoch-recreated',
      snapshotVersion: 1,
      activeTabType: null
    })
    const recreatedFrame = recordReceivedWebSessionTabsSnapshot(ENV, recreated)
    expect(
      shouldApplyRecoveredWebSessionTabsSnapshot(ENV, recreated, recreatedFrame) &&
        shouldApplyWebSessionTabsSnapshot(recreated, ENV)
    ).toBe(true)
  })

  it('accepts a replayed same-epoch same-version snapshot after a transport reconnect', () => {
    // Reconnect can replay unchanged epoch/version; reset replay once or monotonic gating freezes shared-control mirrors (#7718).
    const snapshot = makeSnapshot([], { snapshotVersion: 5, activeTabType: null })

    expect(shouldApplyWebSessionTabsSnapshot(snapshot, ENV)).toBe(true)
    // Same frame again during normal operation: still rejected as stale.
    expect(shouldApplyWebSessionTabsSnapshot(snapshot, ENV)).toBe(false)

    acceptReplayedWebSessionTabsSnapshot(ENV, snapshot.worktree)
    const older = makeSnapshot([], { snapshotVersion: 4, activeTabType: null })
    expect(shouldApplyWebSessionTabsSnapshot(older, ENV)).toBe(false)
    expect(shouldApplyWebSessionTabsSnapshot(snapshot, ENV)).toBe(true)

    // After replay reset, normal same-epoch ordering resumes.
    expect(shouldApplyWebSessionTabsSnapshot(older, ENV)).toBe(false)
    const newer = makeSnapshot([], { snapshotVersion: 6, activeTabType: null })
    expect(shouldApplyWebSessionTabsSnapshot(newer, ENV)).toBe(true)
  })

  it('scopes the replay reset to the replayed environment and worktree', () => {
    const snapshot = makeSnapshot([], { snapshotVersion: 5, activeTabType: null })
    const otherWorktree = makeSnapshot([], {
      worktree: 'repo::/other-worktree',
      snapshotVersion: 5,
      activeTabType: null
    })

    expect(shouldApplyWebSessionTabsSnapshot(snapshot, ENV)).toBe(true)
    expect(shouldApplyWebSessionTabsSnapshot(otherWorktree, ENV)).toBe(true)

    acceptReplayedWebSessionTabsSnapshot(ENV, snapshot.worktree)

    // Only the replayed worktree re-applies; the other stays gated.
    expect(shouldApplyWebSessionTabsSnapshot(otherWorktree, ENV)).toBe(false)
    expect(shouldApplyWebSessionTabsSnapshot(snapshot, ENV)).toBe(true)
  })

  const makeFloatingWorkspaceState = () => {
    const floatingTab: TerminalTab = {
      id: 'floating-tab-1',
      ptyId: 'pty-floating-1',
      worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
      title: 'VPS tmux',
      defaultTitle: 'Terminal',
      customTitle: null,
      color: null,
      sortOrder: 0,
      createdAt: NOW
    }
    const floatingUnifiedTab: Tab = {
      id: floatingTab.id,
      entityId: floatingTab.id,
      groupId: 'floating-group',
      worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
      contentType: 'terminal',
      label: floatingTab.title,
      customLabel: null,
      color: null,
      sortOrder: 0,
      createdAt: NOW,
      isPreview: false
    }
    return {
      floatingTab,
      state: makeState({
        activeWorktreeId: FLOATING_TERMINAL_WORKTREE_ID,
        tabsByWorktree: { [FLOATING_TERMINAL_WORKTREE_ID]: [floatingTab] },
        ptyIdsByTabId: { [floatingTab.id]: ['pty-floating-1'] },
        unifiedTabsByWorktree: { [FLOATING_TERMINAL_WORKTREE_ID]: [floatingUnifiedTab] },
        groupsByWorktree: {
          [FLOATING_TERMINAL_WORKTREE_ID]: [
            {
              id: 'floating-group',
              worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
              activeTabId: floatingTab.id,
              tabOrder: [floatingTab.id],
              recentTabIds: [floatingTab.id]
            }
          ]
        },
        activeTabId: floatingTab.id,
        activeTabIdByWorktree: { [FLOATING_TERMINAL_WORKTREE_ID]: floatingTab.id }
      })
    }
  }

  it('ignores remote snapshots for the local floating workspace', () => {
    const { state } = makeFloatingWorkspaceState()

    const patch = applyWebSessionTabsSnapshot(
      state,
      makeSnapshot([], {
        worktree: FLOATING_TERMINAL_WORKTREE_ID,
        activeTabId: null,
        activeTabType: null
      }),
      ENV,
      NOW
    )

    expect(patch).toBe(state)
  })

  it('applies agent-session-scoped frames for the floating workspace (host-created chats)', () => {
    // The voice-control chief of staff is a host-created structured session bound to the
    // floating workspace; the panel never creates chat tabs itself, so this lane is the
    // only way one becomes visible. Non-agent tabs must stay untouched.
    const { floatingTab, state } = makeFloatingWorkspaceState()
    const agentTab = {
      type: 'agent-session' as const,
      id: 'agent-session:chief-1',
      title: 'Claude Chat',
      sessionId: 'chief-1',
      agent: 'claude' as const,
      isActive: false
    }

    const patch = applyWebSessionTabsSnapshot(
      state,
      makeSnapshot([agentTab], {
        worktree: FLOATING_TERMINAL_WORKTREE_ID,
        activeTabId: null,
        activeTabType: null
      }),
      // Only the local structured-session owner's agent-session lane may write the floating
      // workspace; a remote environment id is refused by the floating gate.
      LOCAL_STRUCTURED_SESSION_OWNER,
      NOW,
      { contentScope: 'agent-session', preserveLocalLayout: true, terminalPtyMode: 'local' }
    )

    expect(patch).not.toBe(state)
    expect(patch.unifiedTabsByWorktree?.[FLOATING_TERMINAL_WORKTREE_ID]).toContainEqual(
      expect.objectContaining({ entityId: 'chief-1', contentType: 'agent-session' })
    )
    // The local terminal is retained, never reconciled away by the scoped frame.
    expect(
      (patch.tabsByWorktree?.[FLOATING_TERMINAL_WORKTREE_ID] ??
        state.tabsByWorktree[FLOATING_TERMINAL_WORKTREE_ID]) satisfies TerminalTab[]
    ).toEqual([floatingTab])
  })

  it('suppresses a tab the client is closing until the host confirms removal (no close flash)', () => {
    const surface = {
      type: 'terminal' as const,
      id: HOST_SURFACE_ID,
      parentTabId: 'host-tab-1',
      leafId: LEAF_ID,
      title: 'Terminal',
      status: 'ready' as const,
      terminal: 'term_host',
      isActive: true
    }
    // Client closed host-tab-1; an in-flight pre-close snapshot still lists it.
    recordWebSessionCloseIntent({ environmentId: ENV }, WT, 'host-tab-1', NOW)
    const stalePreClose = applyWebSessionTabsSnapshot(
      makeState(),
      makeSnapshot([surface]),
      ENV,
      NOW
    )
    expect((stalePreClose.tabsByWorktree?.[WT] ?? []).map((tab) => tab.id)).not.toContain(
      toWebTerminalSurfaceTabId('host-tab-1')
    )

    // Host omission clears close intent; a genuinely new tab reusing that ID must show.
    applyWebSessionTabsSnapshot(makeState(), makeSnapshot([]), ENV, NOW + 1)
    const reopened = applyWebSessionTabsSnapshot(
      makeState(),
      makeSnapshot([surface], { snapshotVersion: 5 }),
      ENV,
      NOW + 2
    )
    expect((reopened.tabsByWorktree?.[WT] ?? []).map((tab) => tab.id)).toContain(
      toWebTerminalSurfaceTabId('host-tab-1')
    )
  })

  it('reapplies an unchanged host snapshot after a lifecycle close is refused', () => {
    const surface = {
      type: 'terminal' as const,
      id: HOST_SURFACE_ID,
      parentTabId: 'host-tab-1',
      leafId: LEAF_ID,
      title: 'Terminal',
      status: 'ready' as const,
      terminal: 'term_host',
      isActive: true
    }
    const authoritative = makeSnapshot([surface], { snapshotVersion: 6 })

    const initial = makeState()
    recordWebSessionCloseIntent({ environmentId: ENV }, WT, 'host-tab-1', NOW)
    const hiddenPatch = applyFreshWebSessionTabsSnapshot(initial, authoritative, ENV, NOW)
    const hidden = { ...initial, ...(hiddenPatch as Partial<WebSessionTabsSyncState>) }
    expect((hidden.tabsByWorktree[WT] ?? []).map((tab) => tab.id)).not.toContain(
      toWebTerminalSurfaceTabId('host-tab-1')
    )

    // Live-PTY refusal needs unchanged snapshot replay immediately, without waiting for a publish.
    clearWebSessionCloseIntent({ environmentId: ENV }, WT, 'host-tab-1')
    acceptReplayedWebSessionTabsSnapshot(ENV, WT)
    const restoredPatch = applyFreshWebSessionTabsSnapshot(hidden, authoritative, ENV, NOW + 1)
    const restored = { ...hidden, ...(restoredPatch as Partial<WebSessionTabsSyncState>) }
    expect((restored.tabsByWorktree[WT] ?? []).map((tab) => tab.id)).toContain(
      toWebTerminalSurfaceTabId('host-tab-1')
    )
  })

  it('does not let a replay reset clear another close intent from an older snapshot', () => {
    const current = makeSnapshot([], { snapshotVersion: 6, activeTabType: null })
    expect(shouldApplyWebSessionTabsSnapshot(current, ENV)).toBe(true)
    recordWebSessionCloseIntent({ environmentId: ENV }, WT, 'host-tab-2', NOW)

    acceptReplayedWebSessionTabsSnapshot(ENV, WT)
    const state = makeState()
    const stalePatch = applyFreshWebSessionTabsSnapshot(
      state,
      makeSnapshot([], { snapshotVersion: 5, activeTabType: null }),
      ENV,
      NOW + 1
    )

    expect(stalePatch).toBe(state)
    expect(isWebSessionCloseIntentPending({ environmentId: ENV }, WT, 'host-tab-2', NOW + 1)).toBe(
      true
    )
  })

  it('keeps a client reorder until the host echoes it (no order snap-back)', () => {
    const local1 = toWebTerminalSurfaceTabId('host-tab-1')
    const local2 = toWebTerminalSurfaceTabId('host-tab-2')
    const surfaces: RuntimeMobileSessionTabsResult['tabs'] = [
      {
        type: 'terminal',
        id: `host-tab-1::${LEAF_ID}`,
        parentTabId: 'host-tab-1',
        leafId: LEAF_ID,
        title: 'Terminal 1',
        status: 'ready',
        terminal: 'term_host_1',
        isActive: true
      },
      {
        type: 'terminal',
        id: `host-tab-2::${SECOND_LEAF_ID}`,
        parentTabId: 'host-tab-2',
        leafId: SECOND_LEAF_ID,
        title: 'Terminal 2',
        status: 'ready',
        terminal: 'term_host_2',
        isActive: false
      }
    ]
    const groupWithOrder = (tabOrder: string[]): RuntimeMobileSessionTabsResult['tabGroups'] => [
      { id: 'host-group-1', activeTabId: 'host-tab-1', tabOrder }
    ]

    // Optimistic reorder must survive in-flight pre-move host order.
    recordWebSessionReorderIntent({ environmentId: ENV }, WT, 'host-group-1', [local2, local1], NOW)
    const stalePreMove = applyWebSessionTabsSnapshot(
      makeState(),
      makeSnapshot(surfaces, { tabGroups: groupWithOrder(['host-tab-1', 'host-tab-2']) }),
      ENV,
      NOW
    ) as Partial<WebSessionTabsSyncState>
    expect(stalePreMove.groupsByWorktree?.[WT]?.[0]?.tabOrder).toEqual([local2, local1])

    // Host confirmation clears reorder intent; later host order changes must apply.
    applyWebSessionTabsSnapshot(
      makeState(),
      makeSnapshot(surfaces, {
        snapshotVersion: 5,
        tabGroups: groupWithOrder(['host-tab-2', 'host-tab-1'])
      }),
      ENV,
      NOW + 1
    )
    const reverted = applyWebSessionTabsSnapshot(
      makeState(),
      makeSnapshot(surfaces, {
        snapshotVersion: 6,
        tabGroups: groupWithOrder(['host-tab-1', 'host-tab-2'])
      }),
      ENV,
      NOW + 2
    ) as Partial<WebSessionTabsSyncState>
    expect(reverted.groupsByWorktree?.[WT]?.[0]?.tabOrder).toEqual([local1, local2])
  })
})
