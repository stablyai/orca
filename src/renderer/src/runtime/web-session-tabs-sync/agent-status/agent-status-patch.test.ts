import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  markRendererOwnedAgentStatusWrite,
  registerRendererOwnedAgentStatusPane,
  resolveRendererOwnedAgentStatusTiming
} from '@/lib/agent-status/ownership/renderer-owned-agent-status-registry'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import type { RuntimeMobileSessionTerminalClientTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { toWebTerminalSurfaceTabId } from '#shared/workspace-layout/terminal-surface-id'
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
import { buildMirroredAgentStatusPatch } from './agent-status-patch'

const HOST_TAB_ID = 'host-tab-1'
const TAB_ID = toWebTerminalSurfaceTabId(HOST_TAB_ID)
const PANE_KEY = `${TAB_ID}:${LEAF_ID}`
const OTHER_LEAF_ID = '22222222-2222-4222-8222-222222222222'

function hostFrame(
  agentStatus?: AgentStatusEntry,
  leafId = LEAF_ID
): RuntimeMobileSessionTerminalClientTab {
  return {
    type: 'terminal',
    id: `${HOST_TAB_ID}::${leafId}`,
    title: 'Claude Code',
    parentTabId: HOST_TAB_ID,
    leafId,
    isActive: true,
    status: 'ready',
    terminal: `term_${leafId}`,
    ...(agentStatus ? { agentStatus } : {})
  }
}

function hostStatus(state: AgentStatusEntry['state'], updatedAt = NOW - 5_000): AgentStatusEntry {
  return {
    state,
    prompt: 'fix the build',
    agentType: 'claude',
    paneKey: `${HOST_TAB_ID}:${LEAF_ID}`,
    worktreeId: WT,
    updatedAt,
    stateStartedAt: updatedAt,
    stateHistory: []
  }
}

describe('buildMirroredAgentStatusPatch host omission after pane unmount (#22445)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    resetMirroredTerminalTabsForTests()
    resetWebSessionTabsSyncTestState()
  })

  afterEach(() => {
    vi.useRealTimers()
    resetMirroredTerminalTabsForTests()
    resetWebSessionTabsSyncTestState()
  })

  function applyFrame(
    store: ReturnType<typeof createTestStore>,
    surfaces: RuntimeMobileSessionTerminalClientTab[],
    now = NOW
  ): void {
    const currentTabs = store.getState().tabsByWorktree[WT] ?? []
    const patch = buildMirroredAgentStatusPatch(
      store.getState(),
      currentTabs,
      surfaces,
      [],
      ENV,
      WT,
      new Set(),
      now
    )
    store.setState(patch ?? {})
  }

  function writeFromBytes(
    store: ReturnType<typeof createTestStore>,
    state: AgentStatusEntry['state'],
    overrides: Partial<{ restoredUnconfirmed: boolean }> = {}
  ): void {
    markRendererOwnedAgentStatusWrite(PANE_KEY)
    const timing = resolveRendererOwnedAgentStatusTiming(
      store.getState().agentStatusByPaneKey.get(PANE_KEY)
    )
    store
      .getState()
      .setAgentStatus(
        PANE_KEY,
        { state, prompt: 'fix the build', agentType: 'claude', ...overrides },
        undefined,
        timing,
        { worktreeId: WT, connectionId: ENV, tabId: TAB_ID }
      )
    expect(store.getState().agentStatusByPaneKey.get(PANE_KEY)?.state).toBe(state)
  }

  function writeFromBytesThenUnmount(
    store: ReturnType<typeof createTestStore>,
    state: AgentStatusEntry['state'],
    overrides: Partial<{ restoredUnconfirmed: boolean }> = {}
  ): void {
    const unmount = registerRendererOwnedAgentStatusPane(PANE_KEY, ENV)
    writeFromBytes(store, state, overrides)
    unmount()
  }

  it('preserves a fresh client-derived waiting/blocked status after unmount until it expires', () => {
    for (const state of ['waiting', 'blocked'] as const) {
      const store = createTestStore()
      writeFromBytesThenUnmount(store, state)

      applyFrame(store, [hostFrame()], NOW + 1_000)
      expect(store.getState().agentStatusByPaneKey.get(PANE_KEY)?.state).toBe(state)

      applyFrame(store, [hostFrame()], NOW + 31 * 60 * 1000)
      expect(store.getState().agentStatusByPaneKey.get(PANE_KEY)).toBeUndefined()
    }
  })

  it('preserves a fresh client-derived blocker after unmount even after an earlier host turn', () => {
    const priorHostTurn = createTestStore()
    applyFrame(priorHostTurn, [hostFrame(hostStatus('working'))])
    writeFromBytesThenUnmount(priorHostTurn, 'waiting')

    applyFrame(priorHostTurn, [hostFrame()], NOW + 1_000)
    expect(priorHostTurn.getState().agentStatusByPaneKey.get(PANE_KEY)?.state).toBe('waiting')

    const fencedHostTurn = createTestStore()
    const unmount = registerRendererOwnedAgentStatusPane(PANE_KEY, ENV)
    writeFromBytes(fencedHostTurn, 'blocked')
    applyFrame(fencedHostTurn, [hostFrame(hostStatus('working'))])
    unmount()

    applyFrame(fencedHostTurn, [hostFrame()], NOW + 1_000)
    expect(fencedHostTurn.getState().agentStatusByPaneKey.get(PANE_KEY)?.state).toBe('blocked')
  })

  it('deletes a host-published waiting/blocked status when the host omits it', () => {
    const hostWaiting = createTestStore()
    applyFrame(hostWaiting, [hostFrame(hostStatus('waiting'))])
    expect(hostWaiting.getState().agentStatusByPaneKey.get(PANE_KEY)?.state).toBe('waiting')

    applyFrame(hostWaiting, [hostFrame()], NOW + 1_000)
    expect(hostWaiting.getState().agentStatusByPaneKey.get(PANE_KEY)).toBeUndefined()

    const hostPierced = createTestStore()
    const unmount = registerRendererOwnedAgentStatusPane(PANE_KEY, ENV)
    writeFromBytes(hostPierced, 'working')
    applyFrame(hostPierced, [hostFrame(hostStatus('blocked'))])
    expect(hostPierced.getState().agentStatusByPaneKey.get(PANE_KEY)?.state).toBe('blocked')
    unmount()

    applyFrame(hostPierced, [hostFrame()], NOW + 1_000)
    expect(hostPierced.getState().agentStatusByPaneKey.get(PANE_KEY)).toBeUndefined()
  })

  it('deletes an unmounted client blocker when its split closes or its tab exits', () => {
    const splitClosed = createTestStore()
    writeFromBytesThenUnmount(splitClosed, 'waiting')

    applyFrame(splitClosed, [hostFrame(undefined, OTHER_LEAF_ID)], NOW + 1_000)
    expect(splitClosed.getState().agentStatusByPaneKey.get(PANE_KEY)).toBeUndefined()

    const tabExited = createTestStore()
    tabExited.setState(
      applyWebSessionTabsSnapshot(
        tabExited.getState(),
        makeSnapshot([hostFrame()], { snapshotVersion: 1 }),
        ENV,
        NOW
      )
    )
    writeFromBytesThenUnmount(tabExited, 'blocked')

    tabExited.setState(
      applyWebSessionTabsSnapshot(
        tabExited.getState(),
        makeSnapshot([], {
          snapshotVersion: 2,
          closedTerminalSurfaces: [{ parentTabId: HOST_TAB_ID, reason: 'pty-exit' }]
        }),
        ENV,
        NOW + 1_000
      )
    )
    expect(tabExited.getState().agentStatusByPaneKey.get(PANE_KEY)).toBeUndefined()
  })

  it('deletes unmounted non-blocker and restoredUnconfirmed rows when the host omits status', () => {
    const workingStore = createTestStore()
    writeFromBytesThenUnmount(workingStore, 'working')
    applyFrame(workingStore, [hostFrame()], NOW + 1_000)
    expect(workingStore.getState().agentStatusByPaneKey.get(PANE_KEY)).toBeUndefined()

    const hydratedStore = createTestStore()
    writeFromBytesThenUnmount(hydratedStore, 'waiting', { restoredUnconfirmed: true })
    applyFrame(hydratedStore, [hostFrame()], NOW + 1_000)
    expect(hydratedStore.getState().agentStatusByPaneKey.get(PANE_KEY)).toBeUndefined()
  })

  it('adopts a newer host update over a retained unmounted client blocker', () => {
    const store = createTestStore()
    writeFromBytesThenUnmount(store, 'waiting')

    applyFrame(store, [hostFrame()], NOW + 1_000)
    expect(store.getState().agentStatusByPaneKey.get(PANE_KEY)?.state).toBe('waiting')

    applyFrame(store, [hostFrame(hostStatus('done', NOW + 5_000))], NOW + 5_000)
    const updated = store.getState().agentStatusByPaneKey.get(PANE_KEY)
    expect(updated?.state).toBe('done')
    expect(updated?.mirroredEvidenceReceivedAt).toBe(NOW + 5_000)
  })
})
