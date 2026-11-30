// Perf contract for #45032: a completion-stamp-only hook status reaches the completion observer and rebuilds no open
// dashboard pop-out snapshot (live rows reach it as patches); a change to the cards' inputs still rebuilds once.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { useAppStore } from '../../../store/index'
import { watchSnapshotInputs } from '../../../components/dashboard/popout-bridge/useDashboardPopoutBridge'
import { observeAgentHookCompletionForNotification } from '../../../components/terminal-pane/agent-completion/hook-lane/agent-hook-completion-notifications'
import { createAgentStatusEventApplicator } from './agent-status-event-applicator'

vi.mock(
  '../../../components/terminal-pane/agent-completion/hook-lane/agent-hook-completion-notifications',
  () => ({ observeAgentHookCompletionForNotification: vi.fn() })
)

const WORKTREE = 'repo-1::/work/feature'
const LEAF = '11111111-1111-4111-8111-111111111111'

function seedPanes(count: number): string[] {
  const tabs = Array.from({ length: count }, (_, i) => ({
    id: `tab-${count}-${i}`,
    title: 'Terminal',
    worktreeId: WORKTREE
  }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test fixture holding only the fields this path reads
  useAppStore.setState({
    workspaceSessionReady: true,
    tabsByWorktree: { [WORKTREE]: tabs }
  } as unknown as Partial<ReturnType<typeof useAppStore.getState>>)
  return tabs.map((tab) => `${tab.id}:${LEAF}`)
}

function status(paneKey: string, receivedAt: number, extra: Partial<AgentStatusIpcPayload> = {}) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test fixture holding only the fields this path reads
  return {
    paneKey,
    state: 'working',
    prompt: 'watch the build',
    agentType: 'claude',
    connectionId: null,
    worktreeId: WORKTREE,
    receivedAt,
    stateStartedAt: 1_000,
    ...extra
  } as unknown as AgentStatusIpcPayload
}

describe('stamp-only status in the renderer', () => {
  beforeEach(() => {
    vi.mocked(observeAgentHookCompletionForNotification).mockClear()
  })

  it.each([100, 1_000])('rebuilds no pop-out snapshot across %i cards', (count) => {
    const panes = seedPanes(count)
    const apply = createAgentStatusEventApplicator({
      pendingAgentStatusEvents: [],
      transientClearWatermarkByConnectionId: new Map(),
      enqueuePendingAgentStatus: () => {}
    })
    for (const paneKey of panes) {
      expect(apply(status(paneKey, 2_000))).toBe('applied')
    }
    const rebuilds = vi.fn()
    const stop = watchSnapshotInputs(rebuilds)
    try {
      const target = panes[count - 1]
      expect(
        apply(status(target, 3_000, { turnCompletedAt: 2_500, turnCompletionOnly: true }))
      ).toBe('applied')
      expect(rebuilds).toHaveBeenCalledTimes(0)
      expect(observeAgentHookCompletionForNotification).toHaveBeenLastCalledWith(
        expect.objectContaining({
          paneKey: target,
          payload: expect.objectContaining({ turnCompletedAt: 2_500 })
        })
      )

      useAppStore.setState({
        tabsByWorktree: { [WORKTREE]: [...useAppStore.getState().tabsByWorktree[WORKTREE]] }
      })
      expect(rebuilds).toHaveBeenCalledTimes(1)
    } finally {
      stop()
    }
  })
})
