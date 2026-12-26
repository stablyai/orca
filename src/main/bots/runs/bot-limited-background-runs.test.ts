import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type { OrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address'
import type { AutomationRunEvent } from '../../../shared/automation-event-triggers'
import { agentSessionFailureFact } from '../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../shared/agent-session/failures/agent-session-failure-words'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { activeProviderContext } from '../../../shared/agent-session/conversation-context/agent-session-provider-context'
import { agentSessionMessagePayload } from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { applyAgentSessionStatusEvent } from '../../../shared/agent-session/view/agent-session-status-snapshot-fold'
import type {
  AgentSessionStatusEvent,
  AgentSessionStatusSummary
} from '../../../shared/agent-session/agent-session-wire'
import {
  hostUsageLimitStops,
  type UsageLimitStopFeed
} from '../../../shared/bots/hosts/host-usage-limit-stops'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_NOW,
  HOST_TEST_THREAD,
  hostTestMessage,
  hostTestOperationId
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  appendFailedTurn,
  appendUsageLimitedTurn
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limited-turn.test-fixture'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { StructuredAgentSessionHostDeps } from '../../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import type { BotRunReconcile } from '../../automations/bot-automation-launch'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  asRuntime,
  attachChat,
  botLoc,
  HOME,
  makeBot,
  testChatId
} from '../chats/bot-finished-chat-close.test-fixture'
import { runtimeBotAutomationSessions } from './bot-automation-sessions'

const BOT = makeBot(HOME)
const AUTOMATION_ID = 'auto-1'
const RESETS_AT = HOST_TEST_NOW + 60_000
const AUTO_CONTINUE_OFF: NonNullable<StructuredAgentSessionHostDeps['usageLimitAutoContinue']> = {
  isEnabled: () => false,
  isWorkspaceAsleep: () => false,
  subscribe: () => () => {}
}
const WEBHOOK_EVENT = {
  triggerId: 'hook-1',
  source: 'webhook',
  event: 'call',
  key: 'call-1',
  occurredAt: 1
} satisfies AutomationRunEvent

type SavedRun = Pick<
  AutomationRun,
  | 'id'
  | 'automationId'
  | 'chatSessionId'
  | 'trigger'
  | 'status'
  | 'scheduledFor'
  | 'createdAt'
  | 'notStarted'
  | 'event'
>

function savedRun(
  id: string,
  chatSessionId: string,
  scheduledFor: number,
  overrides?: Partial<SavedRun>
): SavedRun {
  return {
    id,
    automationId: AUTOMATION_ID,
    chatSessionId,
    trigger: 'scheduled',
    status: 'dispatch_failed',
    scheduledFor,
    createdAt: scheduledFor,
    ...overrides
  }
}

function reconcile(scheduledFor: number, overrides?: Partial<BotRunReconcile>): BotRunReconcile {
  return {
    automationId: AUTOMATION_ID,
    bot: BOT,
    scheduledFor,
    rerun: false,
    succeeded: true,
    ...overrides
  }
}

type RuntimeOptions = {
  ownedBy?: ReadonlyMap<string, string | undefined>
  orchestrationDb?: () => unknown
}

function makeRuntime(runs: SavedRun[], options: RuntimeOptions = {}): OrcaRuntimeService {
  const ownedBy = new Map<string, string | undefined>()
  if (options.ownedBy) {
    for (const [root, automationId] of options.ownedBy) {
      ownedBy.set(root, automationId)
    }
  } else {
    for (const run of runs) {
      if (run.chatSessionId && run.automationId) {
        ownedBy.set(run.chatSessionId, run.automationId)
      }
    }
  }
  const defaultDb = {
    botConversationActsFor: {
      listBotConversationActsFor: (roots: readonly string[]) =>
        new Map(
          roots.flatMap((root) => {
            if (!ownedBy.has(root)) {
              return []
            }
            const automationId = ownedBy.get(root)
            return [
              [
                root,
                {
                  actsFor: [{ kind: 'owner' as const }],
                  ...(automationId ? { automationId } : {})
                }
              ]
            ]
          })
        )
    }
  }
  const getDb = options.orchestrationDb ?? (() => defaultDb)
  return asRuntime({
    bots: { list: () => [BOT] },
    listAutomationRuns: () => runs,
    getExistingOrchestrationDb: () => getDb()
  })
}

function watchUsageLimitStops(host: StructuredAgentSessionHost) {
  const snapshot = new Map<string, AgentSessionStatusSummary>()
  const listeners = new Set<(change?: ReadonlySet<string> | null) => void>()
  const feed: UsageLimitStopFeed = {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    }
  }
  const stops = hostUsageLimitStops(feed)
  const unsubscribeStops = stops.subscribe(() => {})
  const emit = (event: AgentSessionStatusEvent) => {
    const touched = applyAgentSessionStatusEvent(snapshot, event)
    const change = event.type === 'snapshot' ? null : new Set(touched)
    for (const listener of listeners) {
      listener(change)
    }
  }
  let unsubscribeStatus = host.subscribeStatus({ id: 'limited-runs-test', emit })
  return {
    stopsAt: (now: number) => stops.stopsAt(now).map((stop) => stop.sessionId),
    reattach: (next: StructuredAgentSessionHost) => {
      unsubscribeStatus()
      unsubscribeStatus = next.subscribeStatus({ id: 'limited-runs-test', emit })
    },
    dispose: () => {
      unsubscribeStatus()
      unsubscribeStops()
    }
  }
}

let rig: QueuedMessageTestRig | undefined
let watch: ReturnType<typeof watchUsageLimitStops> | undefined
afterEach(async () => {
  vi.restoreAllMocks()
  watch?.dispose()
  watch = undefined
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  rig = undefined
})

async function ready(current: QueuedMessageTestRig, sessionId: string): Promise<void> {
  await eventually(() =>
    expect(current.host.collaboratorsForTests().sessions.get(sessionId)?.child?.phase).toBe('ready')
  )
}

async function startRig(sessionId: string): Promise<QueuedMessageTestRig> {
  const current = (rig = await createQueuedMessageTestRig({
    sessionId,
    location: botLoc(),
    restartable: true,
    usageLimitAutoContinue: AUTO_CONTINUE_OFF
  }))
  setStructuredAgentSessionHost(current.host)
  await ready(current, sessionId)
  await current.host.setSessionTabVisibility(sessionId, false, undefined, { background: true })
  return current
}

async function attachBackground(
  current: QueuedMessageTestRig,
  sessionId: OrcaSessionId
): Promise<void> {
  expect(await attachChat(current.host, sessionId, `thread-${sessionId}`)).toMatchObject({
    ok: true
  })
  await ready(current, sessionId)
  await current.host.setSessionTabVisibility(sessionId, false, undefined, { background: true })
}

async function restart(current: QueuedMessageTestRig): Promise<void> {
  await current.crashRestartHostFromDisk()
  setStructuredAgentSessionHost(current.host)
}

function sendMessage(
  current: QueuedMessageTestRig,
  sessionId: string,
  text: string,
  options?: { delivery?: 'queue-if-active'; internal?: true; personsMessage?: true }
) {
  const body = hostTestMessage(text)
  const clientOperationId = hostTestOperationId()
  const fields = {
    body: agentSessionMessagePayload(body),
    ...(options?.delivery ? { delivery: options.delivery } : {})
  }
  const sent = current.envelope(fields, 'agentSession.send', clientOperationId, sessionId)
  const result = current.host.send(QUEUED_RIG_CALLER, {
    envelope: {
      ...sent,
      expectedRuntimeFence: current.store.getConversation(sessionId)!.currentFence
    },
    ...fields,
    body,
    ...(options?.internal ? {} : { userSend: true as const }),
    ...(options?.personsMessage ? { personsMessage: true as const } : {})
  })
  return { id: clientOperationId, result }
}

async function workingSend(
  current: QueuedMessageTestRig,
  sessionId: string,
  text = 'work on this'
): Promise<string> {
  const { id, result } = sendMessage(current, sessionId, text)
  expect(await result).toMatchObject({ ok: true })
  await eventually(() => {
    if (current.host.collaboratorsForTests().sessions.get(sessionId)?.child?.phase === 'starting') {
      current.proveOpen()
    }
    expect(current.dispatch.mock.calls.some(([call]) => call.clientMessageId === id)).toBe(true)
  })
  return id
}

async function settleAccepted(
  current: QueuedMessageTestRig,
  sessionId: string,
  id: string,
  itemId: string
): Promise<void> {
  await current.host.settleLateDispatch({
    sessionId,
    clientMessageId: id,
    providerIdentity: {
      provider: 'codex',
      threadId:
        activeProviderContext(current.store.getRecord(sessionId)!).head?.handle.nativeId ??
        HOST_TEST_THREAD,
      turnId: `turn-${itemId}`,
      ordinal: 0
    }
  })
}

async function limitSession(
  current: QueuedMessageTestRig,
  sessionId: string,
  name: string
): Promise<void> {
  const sent = await workingSend(current, sessionId)
  await settleAccepted(current, sessionId, sent, `${name}-accepted`)
  const { journal } = await current.host.conversation(sessionId)
  await appendUsageLimitedTurn(journal, {
    fence: current.store.getRecord(sessionId)!.lease.runtimeFence,
    name,
    resetsAt: RESETS_AT,
    userItemId: agentJournalSubmissionKey(sent)
  })
}

async function failSession(
  current: QueuedMessageTestRig,
  sessionId: string,
  name: string
): Promise<void> {
  const sent = await workingSend(current, sessionId)
  await settleAccepted(current, sessionId, sent, `${name}-accepted`)
  const { journal } = await current.host.conversation(sessionId)
  await appendFailedTurn(
    journal,
    {
      fence: current.store.getRecord(sessionId)!.lease.runtimeFence,
      name,
      userItemId: agentJournalSubmissionKey(sent)
    },
    agentSessionFailureFact('providerRejected')
  )
}

async function successSession(
  current: QueuedMessageTestRig,
  sessionId: string,
  name: string
): Promise<void> {
  const sent = await workingSend(current, sessionId)
  await settleAccepted(current, sessionId, sent, `${name}-accepted`)
  const { journal } = await current.host.conversation(sessionId)
  const turn = { provider: 'orca' as const, clientMessageId: name }
  await journal.appendItem(
    turn,
    {
      kind: 'turn',
      turnId: name,
      providerTurnId: name,
      state: 'completed',
      outcome: 'success',
      startedAt: HOST_TEST_NOW,
      completedAt: HOST_TEST_NOW,
      userItemId: agentJournalSubmissionKey(sent)
    },
    {
      fence: current.store.getRecord(sessionId)!.lease.runtimeFence,
      turnScope: AGENT_JOURNAL_THREAD_SCOPE
    }
  )
}

async function queueHumanMessage(
  current: QueuedMessageTestRig,
  sessionId: string,
  text: string
): Promise<void> {
  const { result } = sendMessage(current, sessionId, text, {
    delivery: 'queue-if-active',
    internal: true,
    personsMessage: true
  })
  const sent = await result
  if (!sent.ok || !('queued' in sent.value)) {
    throw new Error(`expected the person's message to queue, got ${JSON.stringify(sent)}`)
  }
}

async function limitSessionWithQueuedPerson(
  current: QueuedMessageTestRig,
  sessionId: string,
  name: string
): Promise<void> {
  const sent = await workingSend(current, sessionId)
  await settleAccepted(current, sessionId, sent, `${name}-accepted`)
  const { journal } = await current.host.conversation(sessionId)
  const record = current.store.getRecord(sessionId)!
  const fence = record.lease.runtimeFence
  const identity = {
    provider: 'codex' as const,
    threadId: activeProviderContext(record).head?.handle.nativeId ?? HOST_TEST_THREAD,
    turnId: `turn-${name}`,
    ordinal: 0
  }
  const turn = {
    kind: 'turn' as const,
    turnId: identity.turnId,
    startedAt: HOST_TEST_NOW,
    userItemId: agentJournalSubmissionKey(sent)
  }
  await journal.appendItem(
    identity,
    { ...turn, state: 'running' },
    { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await queueHumanMessage(current, sessionId, 'follow up from the owner')
  await journal.appendItem(
    identity,
    { ...turn, state: 'completed', outcome: 'failure', completedAt: HOST_TEST_NOW },
    { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await journal.appendItem(
    { provider: 'orca', clientMessageId: `${name}-limit` },
    {
      kind: 'status',
      ...agentSessionFailureWords(
        agentSessionFailureFact('usageLimitReached', { usageLimit: { resetsAt: RESETS_AT } }),
        { surface: 'row' }
      )
    },
    { fence, turnScope: { kind: 'turn', turnItemId: agentJournalItemKey(identity) } }
  )
}

describe('closing superseded usage-limited background runs from run history', () => {
  it('closes a usage-limited background chat after restart without loading it and clears its stop', async () => {
    const S1 = testChatId(1)
    const S2 = testChatId(2)
    const current = await startRig(S1)
    watch = watchUsageLimitStops(current.host)
    await limitSession(current, S1, 's1-limit')
    expect(current.store.isSessionInBackground(S1)).toBe(true)
    const { journal } = await current.host.conversation(S1)
    expect(await journal.reads.usageLimitCut()).not.toBeNull()
    await eventually(() => expect(watch!.stopsAt(HOST_TEST_NOW)).toContain(S1))

    const runs = [savedRun('run-1', S1, 100), savedRun('run-2', S2, 200, { status: 'dispatched' })]
    await restart(current)
    expect(current.host.collaboratorsForTests().sessions.has(S1)).toBe(false)
    watch.reattach(current.host)
    await attachBackground(current, S2)
    await successSession(current, S2, 's2-success')
    const automationSessions = runtimeBotAutomationSessions(makeRuntime(runs))
    await automationSessions.release(S2, reconcile(200))
    expect(current.store.isSessionInBackground(S1)).toBe(false)
    expect(current.host.collaboratorsForTests().sessions.has(S1)).toBe(false)
    expect(watch.stopsAt(HOST_TEST_NOW)).not.toContain(S1)
  })

  it('closes runs limited before and after restart together on the third success', async () => {
    const S1 = testChatId(3)
    const S2 = testChatId(4)
    const S3 = testChatId(5)
    const current = await startRig(S1)
    watch = watchUsageLimitStops(current.host)
    await limitSession(current, S1, 's1-limit')
    await eventually(() => expect(watch!.stopsAt(HOST_TEST_NOW)).toContain(S1))
    const runs = [savedRun('run-1', S1, 100)]
    await restart(current)
    watch.reattach(current.host)
    await attachBackground(current, S2)
    await limitSession(current, S2, 's2-limit')
    await eventually(() => expect(watch!.stopsAt(HOST_TEST_NOW)).toContain(S2))
    runs.push(savedRun('run-2', S2, 200))
    const automationSessions = runtimeBotAutomationSessions(makeRuntime(runs))
    await automationSessions.release(S2, reconcile(200, { succeeded: false }))
    expect(current.store.isSessionInBackground(S2)).toBe(true)

    await attachBackground(current, S3)
    await successSession(current, S3, 's3-success')
    runs.push(savedRun('run-3', S3, 300, { status: 'dispatched' }))
    await automationSessions.release(S3, reconcile(300))
    expect(current.store.isSessionInBackground(S1)).toBe(false)
    expect(current.store.isSessionInBackground(S2)).toBe(false)
    expect(current.host.collaboratorsForTests().sessions.has(S1)).toBe(false)
    expect(current.host.collaboratorsForTests().sessions.has(S2)).toBe(false)
    expect(watch.stopsAt(HOST_TEST_NOW)).not.toContain(S1)
    expect(watch.stopsAt(HOST_TEST_NOW)).not.toContain(S2)
  })

  it('applies the rerun boundary across restart', async () => {
    const S1 = testChatId(6)
    const S2 = testChatId(7)
    const current = await startRig(S1)
    watch = watchUsageLimitStops(current.host)
    await limitSession(current, S1, 's1-limit')
    await eventually(() => expect(watch!.stopsAt(HOST_TEST_NOW)).toContain(S1))
    const runs = [savedRun('run-1', S1, 100), savedRun('run-2', S2, 100, { status: 'dispatched' })]
    await restart(current)
    watch.reattach(current.host)
    await attachBackground(current, S2)
    await successSession(current, S2, 's2-success')
    const automationSessions = runtimeBotAutomationSessions(makeRuntime(runs))
    await automationSessions.release(S2, reconcile(100, { rerun: false }))
    expect(current.store.isSessionInBackground(S1)).toBe(true)
    expect(current.host.collaboratorsForTests().sessions.has(S1)).toBe(false)
    await automationSessions.release(S2, reconcile(100, { rerun: true }))
    expect(current.store.isSessionInBackground(S1)).toBe(false)
    expect(current.host.collaboratorsForTests().sessions.has(S1)).toBe(false)
    expect(watch.stopsAt(HOST_TEST_NOW)).not.toContain(S1)
  })

  it('keeps event, manual replay, ordinary failure, and reused-chat sessions open across restart', async () => {
    const eventChat = testChatId(8)
    const replayChat = testChatId(9)
    const failedChat = testChatId(10)
    const reusedChat = testChatId(11)
    const successChat = testChatId(12)
    const current = await startRig(eventChat)
    watch = watchUsageLimitStops(current.host)
    await limitSession(current, eventChat, 'event-limit')
    await attachBackground(current, replayChat)
    await limitSession(current, replayChat, 'replay-limit')
    await attachBackground(current, failedChat)
    await failSession(current, failedChat, 'ordinary-failure')
    const { journal: failedJournal } = await current.host.conversation(failedChat)
    expect(await failedJournal.reads.usageLimitCut()).toBeNull()
    await attachBackground(current, reusedChat)
    await limitSession(current, reusedChat, 'reused-limit')
    await eventually(() => {
      expect(watch!.stopsAt(HOST_TEST_NOW)).toEqual(
        expect.arrayContaining([eventChat, replayChat, reusedChat])
      )
    })

    const runs = [
      savedRun('event-run', eventChat, 100, { trigger: 'event', event: WEBHOOK_EVENT }),
      savedRun('replay-run', replayChat, 200, { trigger: 'manual', event: WEBHOOK_EVENT }),
      savedRun('failed-run', failedChat, 300),
      savedRun('reused-run-1', reusedChat, 400),
      savedRun('reused-run-2', reusedChat, 400)
    ]
    await restart(current)
    watch.reattach(current.host)
    await attachBackground(current, successChat)
    await successSession(current, successChat, 'success-run')
    runs.push(savedRun('success-run', successChat, 500, { status: 'dispatched' }))
    const automationSessions = runtimeBotAutomationSessions(makeRuntime(runs))
    await automationSessions.release(successChat, reconcile(500))
    for (const guarded of [eventChat, replayChat, failedChat, reusedChat]) {
      expect(current.store.isSessionInBackground(guarded)).toBe(true)
      expect(current.host.collaboratorsForTests().sessions.has(guarded)).toBe(false)
    }
    expect(watch.stopsAt(HOST_TEST_NOW)).toEqual(
      expect.arrayContaining([eventChat, replayChat, reusedChat])
    )
  })

  it('keeps a usage-limited chat with a queued person message open across restart', async () => {
    const S1 = testChatId(13)
    const S2 = testChatId(14)
    const current = await startRig(S1)
    watch = watchUsageLimitStops(current.host)
    await limitSessionWithQueuedPerson(current, S1, 's1-limit')
    const { journal } = await current.host.conversation(S1)
    expect(await journal.reads.usageLimitCut()).not.toBeNull()
    expect((await journal.queuedMessages.list()).some((card) => card.state === 'waiting')).toBe(
      true
    )
    await eventually(() => expect(watch!.stopsAt(HOST_TEST_NOW)).toContain(S1))
    const runs = [savedRun('run-1', S1, 100), savedRun('run-2', S2, 200, { status: 'dispatched' })]
    await restart(current)
    watch.reattach(current.host)
    await attachBackground(current, S2)
    await successSession(current, S2, 's2-success')
    const automationSessions = runtimeBotAutomationSessions(makeRuntime(runs))
    await automationSessions.release(S2, reconcile(200))
    expect(current.store.isSessionInBackground(S1)).toBe(true)
    expect(current.host.collaboratorsForTests().sessions.has(S1)).toBe(false)
    expect(watch.stopsAt(HOST_TEST_NOW)).toContain(S1)
  })

  it('keeps a chat reused by another automation open across restart', async () => {
    const S1 = testChatId(15)
    const S2 = testChatId(16)
    const current = await startRig(S1)
    watch = watchUsageLimitStops(current.host)
    await limitSession(current, S1, 'reused-automation-limit')
    await eventually(() => expect(watch!.stopsAt(HOST_TEST_NOW)).toContain(S1))
    const runs = [
      savedRun('run-a', S1, 100),
      savedRun('run-b', S1, 150, { automationId: 'auto-2' }),
      savedRun('run-s2', S2, 200, { status: 'dispatched' })
    ]
    await restart(current)
    watch.reattach(current.host)
    await attachBackground(current, S2)
    await successSession(current, S2, 's2-success')
    const ownedBy = new Map<string, string | undefined>([
      [S1, AUTOMATION_ID],
      [S2, AUTOMATION_ID]
    ])
    const automationSessions = runtimeBotAutomationSessions(makeRuntime(runs, { ownedBy }))
    await automationSessions.release(S2, reconcile(200))
    expect(current.store.isSessionInBackground(S1)).toBe(true)
    expect(current.host.collaboratorsForTests().sessions.has(S1)).toBe(false)
    expect(watch.stopsAt(HOST_TEST_NOW)).toContain(S1)
  })

  it('keeps chats not owned by the automation and fails closed without a database', async () => {
    const existingChat = testChatId(17)
    const otherAutoChat = testChatId(18)
    const nullDbChat = testChatId(19)
    const S2 = testChatId(20)
    const S3 = testChatId(21)
    const current = await startRig(existingChat)
    watch = watchUsageLimitStops(current.host)
    await limitSession(current, existingChat, 'existing-limit')
    await attachBackground(current, otherAutoChat)
    await limitSession(current, otherAutoChat, 'other-auto-limit')
    await attachBackground(current, nullDbChat)
    await limitSession(current, nullDbChat, 'null-db-limit')
    await eventually(() => {
      expect(watch!.stopsAt(HOST_TEST_NOW)).toEqual(
        expect.arrayContaining([existingChat, otherAutoChat, nullDbChat])
      )
    })
    const runs = [
      savedRun('existing-run', existingChat, 100),
      savedRun('other-run', otherAutoChat, 150),
      savedRun('s2-run', S2, 200, { status: 'dispatched' })
    ]
    const ownedBy = new Map<string, string | undefined>([
      [existingChat, undefined],
      [otherAutoChat, 'auto-2'],
      [nullDbChat, AUTOMATION_ID],
      [S2, AUTOMATION_ID],
      [S3, AUTOMATION_ID]
    ])
    await restart(current)
    watch.reattach(current.host)
    await attachBackground(current, S2)
    await successSession(current, S2, 's2-success')
    const ownedSessions = runtimeBotAutomationSessions(makeRuntime(runs, { ownedBy }))
    await ownedSessions.release(S2, reconcile(200))
    expect(current.store.isSessionInBackground(existingChat)).toBe(true)
    expect(current.store.isSessionInBackground(otherAutoChat)).toBe(true)
    for (const guarded of [existingChat, otherAutoChat]) {
      expect(current.host.collaboratorsForTests().sessions.has(guarded)).toBe(false)
    }
    expect(watch.stopsAt(HOST_TEST_NOW)).toEqual(
      expect.arrayContaining([existingChat, otherAutoChat])
    )

    runs.push(savedRun('null-db-run', nullDbChat, 175))
    await attachBackground(current, S3)
    await successSession(current, S3, 's3-success')
    runs.push(savedRun('s3-run', S3, 300, { status: 'dispatched' }))
    const missingDbSessions = runtimeBotAutomationSessions(
      makeRuntime(runs, { ownedBy, orchestrationDb: () => null })
    )
    await missingDbSessions.release(S3, reconcile(300))
    expect(current.store.isSessionInBackground(nullDbChat)).toBe(true)
    expect(current.host.collaboratorsForTests().sessions.has(nullDbChat)).toBe(false)
    expect(watch.stopsAt(HOST_TEST_NOW)).toContain(nullDbChat)
  })

  it('retries hydration after a transient usage-limit read failure', async () => {
    const S1 = testChatId(22)
    const S2 = testChatId(23)
    const S3 = testChatId(24)
    const current = await startRig(S1)
    watch = watchUsageLimitStops(current.host)
    await limitSession(current, S1, 'transient-limit')
    await eventually(() => expect(watch!.stopsAt(HOST_TEST_NOW)).toContain(S1))
    const runs = [savedRun('run-1', S1, 100), savedRun('run-2', S2, 200, { status: 'dispatched' })]
    await restart(current)
    watch.reattach(current.host)
    await attachBackground(current, S2)
    await successSession(current, S2, 's2-success')
    const automationSessions = runtimeBotAutomationSessions(makeRuntime(runs))
    vi.spyOn(current.host.deps.journalDatabase, 'ensureSessionEpoch').mockRejectedValueOnce(
      new Error('transient read error')
    )
    await automationSessions.release(S2, reconcile(200))
    expect(current.store.isSessionInBackground(S1)).toBe(true)
    expect(current.host.collaboratorsForTests().sessions.has(S1)).toBe(false)
    expect(watch.stopsAt(HOST_TEST_NOW)).toContain(S1)

    await attachBackground(current, S3)
    await successSession(current, S3, 's3-success')
    runs.push(savedRun('run-3', S3, 300, { status: 'dispatched' }))
    await automationSessions.release(S3, reconcile(300))
    expect(current.store.isSessionInBackground(S1)).toBe(false)
    expect(current.host.collaboratorsForTests().sessions.has(S1)).toBe(false)
    expect(watch.stopsAt(HOST_TEST_NOW)).not.toContain(S1)
  })

  it('keeps a tracked chat open when it recovers before being superseded', async () => {
    const S1 = testChatId(25)
    const S2 = testChatId(26)
    const current = await startRig(S1)
    watch = watchUsageLimitStops(current.host)
    await limitSession(current, S1, 'recovered-limit')
    await eventually(() => expect(watch!.stopsAt(HOST_TEST_NOW)).toContain(S1))
    const runs = [savedRun('run-1', S1, 100), savedRun('run-2', S2, 200, { status: 'dispatched' })]
    const automationSessions = runtimeBotAutomationSessions(makeRuntime(runs))
    await automationSessions.release(S1, reconcile(100, { succeeded: false }))
    expect(current.store.isSessionInBackground(S1)).toBe(true)
    const { journal } = await current.host.conversation(S1)
    expect(await journal.reads.usageLimitCut()).not.toBeNull()
    await successSession(current, S1, 's1-recovered')
    expect(await journal.reads.usageLimitCut()).toBeNull()
    await attachBackground(current, S2)
    await successSession(current, S2, 's2-success')
    await automationSessions.release(S2, reconcile(200))
    expect(current.store.isSessionInBackground(S1)).toBe(true)
  })
})
