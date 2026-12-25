// A run whose chat still holds another agent's message must stay listed, though its last turn ended well.
import { afterEach, expect, it } from 'vitest'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentMessageSource } from '../../shared/agent-session/journal/agent-session-message-source'
import { agentSessionMessagePayload } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { BotChatTreeChat } from '../../shared/bots/bot-chat-tree'
import { automationRunOperationId } from '../automations/launch/automation-run-operation'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { withFoldableRuns } from './bot-chat-foldable-runs'
import { botMessageBody } from './bot-run-message-body'

const MAIL: AgentMessageSource = {
  kind: 'agent',
  senders: [],
  orchestration: { message: 'mail-notice', mailbox: 'term_b', dispatchId: null, messages: [] }
}

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  rig = undefined
})

async function turn(chat: QueuedMessageTestRig, sendId: string, state: 'running' | 'completed') {
  await chat.journal().appendItem(
    { provider: 'codex', threadId: THREAD, turnId: `turn-of-${sendId}`, ordinal: 0 },
    {
      kind: 'turn',
      turnId: `turn-of-${sendId}`,
      startedAt: NOW,
      userItemId: agentJournalSubmissionKey(sendId),
      state,
      ...(state === 'completed' ? { completedAt: NOW + 1, outcome: 'success' as const } : {})
    },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
}

async function startsTurn(chat: QueuedMessageTestRig, sendId: string) {
  await dispatched(chat, sendId)
  await chat.settleAccepted(sendId, sendId)
  await turn(chat, sendId, 'running')
}

const dispatched = (chat: QueuedMessageTestRig, sendId: string) =>
  eventually(() =>
    expect(chat.dispatch.mock.calls.map(([call]) => call.clientMessageId)).toContain(sendId)
  )

/** A scheduled run is answering in its own chat when another agent's message queues behind it. */
async function agentMessageQueuedBehindRun() {
  const chat = await createQueuedMessageTestRig({ restartable: true })
  rig = chat
  setStructuredAgentSessionHost(chat.host)
  const runMessage = automationRunOperationId({ id: 'r1', createdAt: NOW }, 'run-message')
  const body = botMessageBody('Check open reviews', {
    automationRun: {
      runId: 'r1',
      automation: {
        id: 'hourly',
        name: 'Hourly check',
        enabled: true,
        nextRunAt: NOW,
        updatedAt: NOW,
        dtstart: NOW,
        rrule: 'FREQ=HOURLY',
        workspaceId: null
      },
      trigger: 'scheduled',
      instructionsLength: 18
    }
  })
  const fields = { body: agentSessionMessagePayload(body), delivery: 'queue-if-active' as const }
  expect(
    await chat.host.send(
      { callerKey: 'automation' },
      { envelope: chat.envelope(fields, 'agentSession.send', runMessage), ...fields, body }
    )
  ).toMatchObject({ ok: true })
  await startsTurn(chat, runMessage)
  const mail = chat.send('The build finished', 'queue-if-active', { internal: true, from: MAIL })
  expect(await mail.result).toMatchObject({ ok: true, value: { queued: { state: 'waiting' } } })
  return { chat, runMessage, mailId: mail.id }
}

/** The chat's record says its last turn ended well: what makes a finished run eligible to fold. */
const endedWell = (chat: QueuedMessageTestRig) =>
  eventually(() =>
    expect(chat.store.getRecord(SESSION)?.lastTurn).toMatchObject({
      state: 'settled',
      outcome: 'success'
    })
  )

async function foldsAs(): Promise<string | undefined> {
  const listed: BotChatTreeChat = {
    chatId: SESSION,
    title: 'Hourly check',
    origin: 'automation',
    live: 'idle',
    lastActiveAt: NOW,
    unread: false,
    closed: false,
    running: [],
    runningTotal: 0,
    finished: [],
    finishedTotal: 0,
    failedTotal: 0
  }
  const run = { id: 'r1', automationId: 'hourly', chatSessionId: SESSION, status: 'completed' }
  const [marked] = await withFoldableRuns(
    [listed],
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the rule reads only these run fields.
    { runs: [run] as never },
    { rootOf: (id) => id },
    readAgentSessionRecordStore()
  )
  return marked?.foldableRunOf
}

it('keeps a run listed while another agent’s message waits, across a quit, until it is gone', async () => {
  const { chat, runMessage, mailId } = await agentMessageQueuedBehindRun()
  // Orca quits between the run's end and the handover.
  chat.host.deps.queuedAgentMessageOwed = () => 'unavailable'
  await turn(chat, runMessage, 'completed')
  await endedWell(chat)
  await chat.crashRestartHostFromDisk()
  setStructuredAgentSessionHost(chat.host)

  expect(await foldsAs()).toBeUndefined()
  expect(await chat.drafts()).toEqual([{ messageId: mailId, state: 'waiting' }])

  await chat.journal().queuedMessages.withdraw([mailId])
  expect(await foldsAs()).toBe('hourly')
})

it('keeps a run listed while a refused message sits in its queue, though a later one ran', async () => {
  const { chat, runMessage, mailId } = await agentMessageQueuedBehindRun()
  await turn(chat, runMessage, 'completed')
  await eventually(async () => expect(await chat.handoff(mailId)).toBeDefined())
  const handedOver = await chat.handoffId(mailId)
  await dispatched(chat, handedOver)
  await chat.settleRejected(handedOver, 'refused')
  const later = chat.send('The deploy finished', 'queue-if-active', { internal: true, from: MAIL })
  await later.result
  await startsTurn(chat, later.id)
  await turn(chat, later.id, 'completed')
  await endedWell(chat)

  expect(await foldsAs()).toBeUndefined()
  expect(await chat.drafts()).toEqual([{ messageId: mailId, state: 'returned' }])
})
