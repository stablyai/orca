// What reaches main for a hook end and its restatements, through the real dispatcher. A lane that
// does not send the hook snapshot is read from the stored row, so its banner must keep the row's
// notification id and done state; a title naming an agent the row lacks would reject the row.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { NotificationDispatchRequest } from '../../../../../shared/notifications/notification-settings-types'
import { useAppStore } from '@/store'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { createAgentCompletionCoordinator } from './agent-completion-coordinator'
import type { AgentCompletionStatusSnapshot } from './agent-completion-coordinator-types'
import { dispatchTerminalNotification } from '../notifications/dispatch-terminal-notification'

const delivered = vi.hoisted((): NotificationDispatchRequest[] => [])
vi.mock('@/attention/agent-attention-notification-delivery', () => ({
  deliverAgentAttentionNotification: (request: NotificationDispatchRequest) => {
    delivered.push(request)
  },
  readAgentAttentionNotificationSound: () => undefined
}))
vi.mock('../notifications/terminal-attention-surface', () => ({
  createTerminalAttentionSurface: () => ({
    hasLiveSession: () => true,
    admitSurface: () => ({ admitted: true, groupId: 'tab-1' }),
    isSurfaceViewed: () => false,
    isWorkspaceViewed: () => false,
    isWorkspaceActive: () => false,
    isWorkspaceMuted: () => false,
    resolveViewedSubjectKey: () => null
  })
}))

const START = 1_800_000_000_000
const DONE_AT = START + 10_000
const cleanups: (() => void)[] = []
let paneSeq = 0

/** A lane that owns turn ends sends the hook snapshot; one that does not leaves the dispatcher
 *  to read the stored row, which each status replaces as a mirror does. */
function createHarness(ownsTurnEnds: boolean) {
  const paneKey = `tab-${++paneSeq}:11111111-1111-4111-8111-111111111111`
  const coordinator = createAgentCompletionCoordinator({
    paneKey,
    statusLane: 'hook',
    getPtyId: () => 'pty-1',
    usesHookTurnEnds: () => ownsTurnEnds,
    inspectProcess: async () => ({ foregroundProcess: null, hasChildProcesses: false }),
    dispatchCompletion: (title, meta) =>
      dispatchTerminalNotification('wt-1', {
        source: 'agent-task-complete',
        terminalTitle: title,
        paneKey,
        ...(meta?.agentStatus ? { agentStatusSnapshot: meta.agentStatus } : {})
      }),
    readCurrentAgentStatus: () => useAppStore.getState().agentStatusByPaneKey.get(paneKey),
    subscribeCurrentAgentStatus: () => () => {},
    isLive: () => true
  })
  cleanups.push(() => coordinator.dispose())
  const observe = (next: AgentCompletionStatusSnapshot): void => {
    const { programStatus: _facet, ...fields } = next
    const row: AgentStatusEntry = {
      ...fields,
      paneKey,
      updatedAt: Date.now(),
      stateStartedAt: next.stateStartedAt ?? Date.now(),
      stateHistory: []
    }
    useAppStore.setState({ agentStatusByPaneKey: acceptedAgentStatuses([[paneKey, row]]) })
    coordinator.observeHookStatus(next)
  }
  observe({ state: 'working', prompt: 'fix it', agentType: 'claude', stateStartedAt: START })
  return { observe }
}

const done = (
  overrides: Partial<AgentCompletionStatusSnapshot> = {}
): AgentCompletionStatusSnapshot => ({
  state: 'done',
  prompt: 'fix it',
  agentType: 'claude',
  stateStartedAt: DONE_AT,
  ...overrides
})

function agentless(
  overrides: Partial<AgentCompletionStatusSnapshot> = {}
): AgentCompletionStatusSnapshot {
  const { agentType: _agent, ...rest } = done(overrides)
  return rest
}

const expectIdentifiedDone = (): void => {
  for (const request of delivered) {
    expect(request.notificationId).toEqual(expect.any(String))
    expect(request.agentState).toBe('done')
  }
}

describe('hook end banners keep their id and state', () => {
  beforeEach(() => {
    delivered.length = 0
    vi.useFakeTimers()
    vi.setSystemTime(DONE_AT)
  })
  afterEach(() => {
    cleanups.splice(0).forEach((fn) => fn())
    vi.useRealTimers()
  })

  it.each([2_500, 4_000, 8_000])(
    'an unstamped claude end restated without its agent %i ms later is one identified banner',
    (gap) => {
      const h = createHarness(false)
      h.observe(done())
      vi.advanceTimersByTime(gap)
      h.observe(agentless({ lastAssistantMessage: 'Fixed.' }))
      vi.advanceTimersByTime(10_000)
      expect(delivered).toHaveLength(1)
      expectIdentifiedDone()
    }
  )

  it('a re-entered Stop on a lane without the snapshot keeps the stored row, id and state', () => {
    const h = createHarness(false)
    h.observe(done({ turnEndedAt: DONE_AT }))
    vi.advanceTimersByTime(9_000)
    h.observe(agentless({ turnEndedAt: DONE_AT + 9_000, lastAssistantMessage: 'Second.' }))
    vi.advanceTimersByTime(10_000)
    expect(delivered).toHaveLength(2)
    expectIdentifiedDone()
    expect(delivered[1]).toMatchObject({ agentLastAssistantMessage: 'Second.' })
  })

  it('a re-entered Stop on a lane with the snapshot carries the agent into title and snapshot', () => {
    const h = createHarness(true)
    h.observe(done({ turnEndedAt: DONE_AT }))
    vi.advanceTimersByTime(9_000)
    h.observe(agentless({ turnEndedAt: DONE_AT + 9_000, lastAssistantMessage: 'Second.' }))
    vi.advanceTimersByTime(10_000)
    expect(delivered).toHaveLength(2)
    expectIdentifiedDone()
    expect(delivered[1]).toMatchObject({
      agentType: 'claude',
      terminalTitle: 'claude',
      agentLastAssistantMessage: 'Second.'
    })
  })

  it('an end first seen unstamped, then stamped at its own state time, is one banner', () => {
    const h = createHarness(true)
    h.observe(done())
    vi.advanceTimersByTime(4_000)
    h.observe(done({ turnEndedAt: DONE_AT }))
    vi.advanceTimersByTime(10_000)
    expect(delivered).toHaveLength(1)
    expectIdentifiedDone()
  })
})
