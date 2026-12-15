import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentJournalRenderItem,
  AgentJournalSnapshot,
  AgentJournalSubmission
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AutomationRun,
  AutomationRunInputRequest
} from '../../../shared/automations/history/automation-run'
import type { TopoRuntimeService } from '../../runtime/topo-runtime'
import type { JournalPublication } from '../../native-chat/agent-session-wire/host/structured-agent-session-conversations'
import { buildProfileStateCutoverFixture } from '../../persistence/profile-state-cutover-fixture'
import { chatRunInputRequest } from './automation-chat-run-observation'
import { automationRunOperationId } from '../launch/automation-run-operation'
import { observeAutomationChatRun } from './observe-automation-chat-run'

const mocks = vi.hoisted(() => ({
  host: {
    automationRun: vi.fn(),
    observeConversationPublications: vi.fn(),
    queuedSendAnswer: vi.fn(async () => null)
  }
}))
vi.mock('../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => mocks.host
}))

function turn(itemId: string, userItemId: string, completed: boolean): AgentJournalRenderItem {
  return {
    itemId,
    revision: 1,
    sequence: 1,
    observedAt: 1,
    body: {
      kind: 'turn',
      turnId: itemId,
      userItemId,
      state: completed ? 'completed' : 'running',
      ...(completed ? { outcome: 'success' as const } : {})
    }
  }
}

function question(
  turnItemId: string,
  state: 'pending' | 'resolved' = 'pending'
): AgentJournalRenderItem {
  return {
    itemId: `question-${turnItemId}`,
    revision: 1,
    sequence: 2,
    observedAt: 1,
    turnScope: { kind: 'turn', turnItemId },
    body: {
      kind: 'question',
      question: 'Which branch should I use?',
      options: [],
      resolution: { state, selectedOptionId: null, resolvedBy: null, resolvedAt: null }
    }
  }
}

function fixture(overrides: Partial<AutomationRun> = {}) {
  const run: AutomationRun = {
    ...buildProfileStateCutoverFixture('/fixture').automationRuns[0],
    // ast-grep-ignore: test-no-wall-clock -- Run timestamps must match the live observation clock.
    createdAt: Date.now(),
    // ast-grep-ignore: test-no-wall-clock -- Run timestamps must match the live observation clock.
    dispatchedAt: Date.now(),
    sessionKind: 'chat',
    chatSessionId: 'claude_chat',
    ...overrides
  }
  const messageId = automationRunOperationId(run, 'reuse-send')
  const records = {
    getOperationRow: (_caller: string, id: string) =>
      id === messageId ? { outcome: { status: 'succeeded', sessionId: 'claude_chat' } } : undefined,
    getConversation: () => ({
      sessionId: 'claude_chat',
      provider: 'claude',
      location: { workspaceId: 'wt-1' }
    })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: observation reaches only these two runtime boundaries.
  const runtime = {
    ensureStructuredAgentSessionHost: vi.fn(),
    openAgentSessionRecordStore: async () => records
  } as unknown as TopoRuntimeService
  const submission: AgentJournalSubmission = {
    clientMessageId: messageId,
    fence: 1,
    payloadFingerprint: 'hash',
    dispatchState: 'accepted',
    providerItemId: null,
    reason: null,
    submittedAt: 1,
    resolvedAt: 2
  }
  const userKey = agentJournalSubmissionKey(messageId)
  const view = (items: AgentJournalRenderItem[]): AgentJournalSnapshot => ({
    sessionId: 'claude_chat',
    cursor: { epoch: 'epoch', sequence: 2 },
    items,
    submissions: [submission]
  })
  let notify: (hint: JournalPublication) => void = () => {}
  mocks.host.observeConversationPublications.mockImplementation((_id, observer) => {
    notify = observer.next
    notify({ kind: 'reset', source: {}, journal: null })
    return () => {}
  })
  return {
    run,
    runtime,
    running: (...extra: AgentJournalRenderItem[]) => view([turn('own', userKey, false), ...extra]),
    completed: () => view([turn('own', userKey, true)]),
    publish: () => notify({ kind: 'reset', source: {}, journal: null })
  }
}

beforeEach(() => {
  vi.clearAllMocks()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('chatRunInputRequest', () => {
  it("reports the run turn's unanswered question and ignores other turns and answered ones", () => {
    const snapshot = (items: AgentJournalRenderItem[]): AgentJournalSnapshot => ({
      sessionId: 's',
      cursor: { epoch: 'e', sequence: 1 },
      items,
      submissions: []
    })
    expect(chatRunInputRequest(snapshot([question('own')]), 'own')).toEqual({
      kind: 'question',
      detail: 'Which branch should I use?'
    })
    expect(chatRunInputRequest(snapshot([question('other')]), 'own')).toBeNull()
    expect(chatRunInputRequest(snapshot([question('own', 'resolved')]), 'own')).toBeNull()
  })
})

describe('chat automation runs waiting for input', () => {
  it('reports the wait, its answer, and then the completed run', async () => {
    const { run, runtime, running, completed, publish } = fixture()
    mocks.host.automationRun.mockResolvedValue(running(question('own')))
    const reports: (AutomationRunInputRequest | null)[] = []
    const observed = observeAutomationChatRun(runtime, run, new AbortController().signal, false, {
      onWaitingForInput: (request) => reports.push(request)
    })
    await vi.waitFor(() => expect(reports).toHaveLength(1))
    expect(reports[0]).toMatchObject({ kind: 'question', detail: 'Which branch should I use?' })

    mocks.host.automationRun.mockResolvedValue(running(question('own', 'resolved')))
    publish()
    await vi.waitFor(() => expect(reports).toHaveLength(2))
    expect(reports[1]).toBeNull()

    mocks.host.automationRun.mockResolvedValue(completed())
    publish()
    await expect(observed).resolves.toMatchObject({ status: 'completed' })
  })

  it('fails once nobody answers within the wait timeout', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { run, runtime, running } = fixture()
    mocks.host.automationRun.mockResolvedValue(running(question('own')))
    const reports: (AutomationRunInputRequest | null)[] = []
    const observed = observeAutomationChatRun(runtime, run, new AbortController().signal, false, {
      onWaitingForInput: (request) => reports.push(request),
      inputWaitTimeoutMs: 60_000
    })
    await vi.waitFor(() => expect(reports).toHaveLength(1))
    await vi.advanceTimersByTimeAsync(61_000)

    await expect(observed).resolves.toMatchObject({
      status: 'dispatch_failed',
      errorCode: 'inputWaitTimedOut'
    })
  })

  it('does not count the wait against the six-hour watch', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const { run, runtime, running } = fixture()
    mocks.host.automationRun.mockResolvedValue(running(question('own')))
    const reports: (AutomationRunInputRequest | null)[] = []
    let settled = false
    void observeAutomationChatRun(runtime, run, new AbortController().signal, false, {
      onWaitingForInput: (request) => reports.push(request),
      inputWaitTimeoutMs: 24 * 60 * 60 * 1000
    }).finally(() => {
      settled = true
    })
    await vi.waitFor(() => expect(reports).toHaveLength(1))
    await vi.advanceTimersByTimeAsync(7 * 60 * 60 * 1000)
    expect(settled).toBe(false)
  })

  it('clears a wait recorded before a restart that was answered while Topo was down', async () => {
    const { run, runtime, running, completed, publish } = fixture({
      status: 'waiting_for_input',
      // ast-grep-ignore: test-no-wall-clock -- The restored wait start is compared to the live clock.
      waitingForInput: { kind: 'question', since: Date.now() - 60_000, detail: null }
    })
    mocks.host.automationRun.mockResolvedValue(running())
    const reports: (AutomationRunInputRequest | null)[] = []
    const observed = observeAutomationChatRun(runtime, run, new AbortController().signal, false, {
      onWaitingForInput: (request) => reports.push(request)
    })
    await vi.waitFor(() => expect(reports).toEqual([null]))

    mocks.host.automationRun.mockResolvedValue(completed())
    publish()
    await expect(observed).resolves.toMatchObject({ status: 'completed' })
  })

  it('keeps the start of a restored wait that is still pending', async () => {
    // ast-grep-ignore: test-no-wall-clock -- The restored wait start is compared to the live clock.
    const since = Date.now() - 60_000
    const { run, runtime, running } = fixture({
      status: 'waiting_for_input',
      waitingForInput: { kind: 'question', since, detail: 'Which branch should I use?' }
    })
    mocks.host.automationRun.mockResolvedValue(running(question('own')))
    const reports: (AutomationRunInputRequest | null)[] = []
    const controller = new AbortController()
    const observed = observeAutomationChatRun(runtime, run, controller.signal, false, {
      onWaitingForInput: (request) => reports.push(request)
    })
    await vi.waitFor(() => expect(reports).toHaveLength(1))
    expect(reports[0]).toMatchObject({ kind: 'question', since })
    controller.abort()
    await expect(observed).rejects.toThrow('request_aborted')
  })
})
