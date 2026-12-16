// A live frame restating an announced turn end must not announce it again: a host can restate a
// `done` without its agent, which used to slip past the coordinator's agent-keyed identity and
// raise a second banner titled with the raw pane key five seconds later.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { RuntimeMobileSessionTerminalClientTab } from '../../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { toWebTerminalSurfaceTabId } from '../../../../../shared/workspace-layout/terminal-surface-id'
import {
  ENV,
  LEAF_ID,
  NOW,
  WT,
  makeSnapshot,
  resetWebSessionTabsSyncTestState
} from '../testing/web-session-tabs-sync.test-fixture'

const observe = vi.hoisted(() => vi.fn())
vi.mock(
  '@/components/terminal-pane/agent-completion/hook-lane/agent-hook-completion-notifications',
  async (actual) => ({
    ...(await actual<object>()),
    observeAgentHookCompletionForNotification: observe
  })
)

const { useAppStore } = await import('@/store')
const { acceptedAgentStatuses } =
  await import('@/store/slices/agent-status/status-ownership/accepted-agent-statuses')
const { createWebSessionTabsSnapshotPatch } = await import('./snapshot-api')
const { applyWebSessionTabsStorePatch } = await import('./store-patch')

const HOST_TAB_ID = 'host-tab-1'
const PANE_KEY = `${toWebTerminalSurfaceTabId(HOST_TAB_ID)}:${LEAF_ID}`
const TURN_END = NOW + 5_000

function surface(agentStatus: Partial<AgentStatusEntry>): RuntimeMobileSessionTerminalClientTab {
  return {
    type: 'terminal',
    id: `${HOST_TAB_ID}::${LEAF_ID}`,
    title: 'Claude Code',
    parentTabId: HOST_TAB_ID,
    leafId: LEAF_ID,
    isActive: true,
    status: 'ready',
    terminal: 'term_agent',
    agentStatus: {
      state: 'done',
      prompt: 'build it',
      paneKey: `${HOST_TAB_ID}:${LEAF_ID}`,
      worktreeId: WT,
      terminalHandle: 'term_agent',
      updatedAt: TURN_END,
      stateStartedAt: TURN_END,
      turnEndedAt: TURN_END,
      stateHistory: [],
      ...agentStatus
    }
  }
}

let version = 0
/** Applies a live `updated` frame the way the session-tabs streams do. */
function liveFrame(agentStatus: Partial<AgentStatusEntry>): void {
  const snapshot = makeSnapshot([surface(agentStatus)], { snapshotVersion: ++version })
  applyWebSessionTabsStorePatch(
    createWebSessionTabsSnapshotPatch(snapshot, ENV),
    {
      frames: [
        {
          environmentId: ENV,
          worktreeId: WT,
          source: snapshot,
          decision: { apply: true, settlesHostMirror: true }
        }
      ]
    },
    snapshot,
    true
  )()
}

const announced = () =>
  observe.mock.calls
    .map(([status]) => status)
    .filter((status) => status.payload.state === 'done' && status.seedOnly !== true)

describe('a live frame restating an announced turn end', () => {
  beforeEach(() => {
    resetWebSessionTabsSyncTestState()
    useAppStore.setState({ agentStatusByPaneKey: acceptedAgentStatuses([]) })
    observe.mockClear()
    version = 0
  })

  it('announces the end once when the host restates it without its agent', () => {
    liveFrame({
      state: 'working',
      agentType: 'claude',
      stateStartedAt: NOW,
      turnEndedAt: undefined
    })
    liveFrame({ agentType: 'claude', lastAssistantMessage: 'Built it.' })
    expect(announced()).toHaveLength(1)
    expect(announced()[0]).toMatchObject({ paneKey: PANE_KEY, payload: { agentType: 'claude' } })

    liveFrame({ updatedAt: TURN_END + 4_000, lastAssistantMessage: 'Built it.' })
    expect(useAppStore.getState().agentStatusByPaneKey.get(PANE_KEY)?.agentType).toBeUndefined()
    expect(announced()).toHaveLength(1)
  })

  it('still announces a new turn end on the same done segment', () => {
    liveFrame({
      state: 'working',
      agentType: 'claude',
      stateStartedAt: NOW,
      turnEndedAt: undefined
    })
    liveFrame({ agentType: 'claude' })
    // A Stop re-entered after a blocking Stop hook: the row stays done, the host stamps a new end.
    liveFrame({ agentType: 'claude', updatedAt: TURN_END + 9_000, turnEndedAt: TURN_END + 9_000 })
    expect(announced().map((status) => status.payload.turnEndedAt)).toEqual([
      TURN_END,
      TURN_END + 9_000
    ])
  })
})
