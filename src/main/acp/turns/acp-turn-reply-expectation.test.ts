import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { MessageInsert } from '../../runtime/orchestration/db/messages/message-insert'
import {
  structuredMailBatchSource,
  structuredMailSource
} from '../../runtime/orchestration/mailbox/structured-mail/structured-mail-source'
import { structuredMailBatchMessage } from '../../runtime/orchestration/mailbox/structured-mail/structured-mail-batch'
import { botRequestNoticePayload } from '../../runtime/orchestration/db/bot-requests/bot-request-outcomes'
import type { MessageRow } from '../../runtime/orchestration/db/orchestration-records'
import { isConversationReport } from '../../external-conversations/external-conversation-turn-opener'
import { orchestrationMailNotice } from '#shared/agent-session/journal/agent-session-message-source'
import { parseOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import { BOT_ITEM_MAIL_SENDER } from '#shared/bots/items/bot-item-mail-sender'
import { botAnswerMailPayload } from '../../runtime/rpc/methods/orchestration/messaging/bot-request-answer'
import { botAnswerStaysInOrca } from '../../bots/requests/bot-answer-view'
import type { BotRequestRecord } from '../../bots/requests/bot-request-view'
import type { BotRequestPurpose } from '../../bots/requests/bot-request-policy'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AutomationRunMessage } from '#shared/automations/automation-run-message'
import { GENERIC_ACP_DIALECT, type AcpDialect } from '../acp-dialects/acp-dialect'
import { HERMES_ACP_DIALECT } from '../acp-dialects/hermes-dialect'
import { sendAcpTurnPrompt } from './acp-structured-turn-settlement'
import { acpTurnSend } from './acp-turn-reply-expectation'

const MAILBOX = 'orca_session_id:11111111-1111-4111-8111-111111111111'
const QUIET = { hermes: { replyExpected: false } }

let db: OrchestrationDb | undefined
afterEach(() => {
  db?.close()
  db = undefined
})

function mail(...messages: Omit<MessageInsert, 'to' | 'subject'>[]): AgentJournalMessageItem {
  db = new OrchestrationDb(':memory:')
  const rows = messages.map((message) =>
    db!.messages.insertMessage({ to: MAILBOX, subject: 'Subject', ...message })
  )
  const from = structuredMailSource({
    db,
    mailboxHandle: MAILBOX,
    dispatchId: null,
    batch: rows,
    senderSnapshot: () => ({ name: 'sender', agent: null })
  })
  return { kind: 'message', role: 'user', blocks: [], from }
}

function itemMail(kind: string): Omit<MessageInsert, 'to' | 'subject'> {
  return {
    from: BOT_ITEM_MAIL_SENDER,
    type: 'status',
    payload: JSON.stringify({ botItems: [{ uid: 'item-1', number: 1, eventId: 'e1', kind }] }),
    orcaAuthored: 'item-mail'
  }
}

/** A bot's answer mail as the reply path writes it, for a request the owner's chat sent. */
function botAnswer(purpose: BotRequestPurpose, fields: Partial<BotRequestRecord> = {}): string {
  const record: BotRequestRecord = {
    fromBotId: 'bot-a',
    fromBotName: 'A',
    toBotId: 'bot-b',
    toBotName: 'B',
    purpose,
    depth: 1,
    askers: [{ kind: 'owner' }],
    request: null,
    conversation: null,
    ...fields
  }
  const staysInOrca = botAnswerStaysInOrca(record, false)
  return botAnswerMailPayload({ requestId: 'r1', view: { next: 'x' }, staysInOrca })
}
const PASSED_ON = { cardless: true } as const

function automationRun(
  event?: AutomationRunMessage['event'],
  fields: Partial<AutomationRunMessage> = {}
): AgentJournalMessageItem {
  const run: AutomationRunMessage = {
    runId: 'run-1',
    automation: {
      id: 'automation-1',
      name: 'Daily check',
      enabled: true,
      nextRunAt: 0,
      updatedAt: 0,
      dtstart: 0,
      rrule: 'FREQ=DAILY',
      workspaceId: 'workspace-1'
    },
    trigger: event ? 'event' : 'scheduled',
    instructionsLength: 5,
    ...(event ? { event } : {}),
    ...fields
  }
  return { kind: 'message', role: 'user', blocks: [], origin: 'automation-run', automationRun: run }
}

/** The `_meta` a turn's `session/prompt` carries, through the real send path. */
function promptMeta(body: AgentJournalMessageItem, dialect: AcpDialect, identity = false) {
  const metas: unknown[] = []
  const deps = {
    connection: {
      prompt: (_prompt: unknown, meta: unknown) => {
        metas.push(meta)
        return new Promise<never>(() => {})
      }
    },
    dialect,
    lane: {
      translator: { injectsPromptIdentity: identity, context: { hidden: { makeWay: () => {} } } }
    }
  }
  const send = acpTurnSend(body, { clientMessageId: 'm1', prompt: [], requestedAt: 0 })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sendAcpTurnPrompt reads only connection.prompt, dialect, and lane.translator's injectsPromptIdentity and context.hidden.makeWay.
  const sendDeps = deps as unknown as Parameters<typeof sendAcpTurnPrompt>[0]
  sendAcpTurnPrompt(sendDeps, { send, sent: false }, 'p1', {
    onResult: () => {},
    onError: () => {}
  })
  return metas[0]
}

describe('a turn whose final message reaches no one tells Hermes so', () => {
  const person: AgentJournalMessageItem = { kind: 'message', role: 'user', blocks: [] }
  const cases: [string, () => AgentJournalMessageItem, unknown][] = [
    // The final message stays in Orca: answers go by reply or item comment, so silence is a fine end.
    ['status mail', () => mail({ from: 'term_worker', type: 'status' }), QUIET],
    [
      'urgent status',
      () => mail({ from: 'term_worker', type: 'status', priority: 'urgent' }),
      QUIET
    ],
    ['question mail', () => mail({ from: 'term_worker', type: 'question' }), QUIET],
    ['handoff mail', () => mail({ from: 'term_worker', type: 'handoff' }), QUIET],
    [
      'status folded with a question',
      () => mail({ from: 'term_a', type: 'status' }, { from: 'term_b', type: 'question' }),
      QUIET
    ],
    ['item status notice', () => mail(itemMail('status')), QUIET],
    ["owner's comment on an item", () => mail(itemMail('commented')), QUIET],
    [
      "another bot's answer the card already shows",
      () => mail({ from: 'term_bot', type: 'status', payload: botAnswer('handoff') }),
      QUIET
    ],
    [
      "another bot's answer the reader sends on by reply",
      () =>
        mail({
          from: 'term_bot',
          type: 'status',
          payload: botAnswer('handoff', { answersRequest: 'm0' })
        }),
      QUIET
    ],
    ['scheduled automation run', () => automationRun(), QUIET],
    // The final message is delivered to someone as an answer.
    [
      "another bot's answer to pass on",
      () => mail({ from: 'term_bot', type: 'status', payload: botAnswer('handoff', PASSED_ON) }),
      undefined
    ],
    [
      "an answer to the reader's own question, to finish the job with",
      () => mail({ from: 'term_bot', type: 'status', payload: botAnswer('question') }),
      undefined
    ],
    [
      'mail Orca cannot read',
      () => mail({ from: 'term_bot', type: 'status', payload: '{"botAnswer":' }),
      undefined
    ],
    [
      'a bot answer from a build that did not say where it goes',
      () =>
        mail({
          from: 'term_bot',
          type: 'status',
          payload: JSON.stringify({ requestId: 'r1', botAnswer: { next: 'x' } })
        }),
      undefined
    ],
    [
      'status folded with an answer to pass on',
      () =>
        mail(
          { from: 'term_a', type: 'status' },
          { from: 'term_bot', type: 'status', payload: botAnswer('handoff', PASSED_ON) }
        ),
      undefined
    ],
    [
      'a report from a worker Orca cannot trace',
      () => mail({ from: 'term_worker', type: 'worker_done' }),
      undefined
    ],
    [
      'a status on a thread, which may answer the reader',
      () => mail({ from: 'term_worker', type: 'status', threadId: 'msg_asked' }),
      undefined
    ],
    ['Run now', () => automationRun(undefined, { trigger: 'manual' }), undefined],
    [
      'reminder coming due',
      () => automationRun(undefined, { wait: { kind: 'deadline', at: 1 } }),
      undefined
    ],
    ["a thread's wait", () => automationRun(undefined, { toConversation: true }), undefined],
    [
      'automation run on a Slack mention',
      () => automationRun({ source: 'slack', event: 'mentioned', occurredAt: 1, asker: 'owner' }),
      undefined
    ],
    ['person at the composer', () => person, undefined]
  ]

  it.each(cases)('%s', (_name, body, expected) => {
    expect(promptMeta(body(), HERMES_ACP_DIALECT)).toEqual(expected)
  })

  it.each(['batch', 'member'])(
    "keeps the reply check for a worker's report in a group room in a %s notice",
    (shape) => {
      db = new OrchestrationDb(':memory:')
      const report = db.messages.insertMessage({
        from: 'term_worker',
        to: MAILBOX,
        type: 'worker_done',
        subject: 'Done'
      })
      const batch = structuredMailBatchSource({
        db,
        mailboxHandle: MAILBOX,
        sessionId: 'bot-group-member-1',
        dispatchId: null,
        batch: [report],
        senderSnapshot: () => ({ name: 'sender', agent: null })
      })
      const from = shape === 'batch' ? batch.from : batch.memberSources().get(report.id)!
      expect(promptMeta({ ...person, from }, HERMES_ACP_DIALECT)).toBeUndefined()
    }
  )

  /** A bot's reply to the reader's thread ask, linked by thread alone. */
  function threadOnlyAnswer(): MessageRow {
    db = new OrchestrationDb(':memory:')
    const request = db.botRequests.admitBotRequest({
      rootKey: 'root',
      fromBotId: 'reader',
      toBotId: 'peer',
      purpose: 'question',
      depth: 1,
      record: JSON.stringify({ askedInConversation: MAILBOX }),
      message: { from: MAILBOX, to: 'term_bot', type: 'question', subject: 'Ready?' }
    })
    if (request.kind !== 'sent') {
      throw new Error('Expected a new request')
    }
    const answer = db.messages.insertMessage({
      from: 'term_bot',
      to: MAILBOX,
      type: 'status',
      subject: 'Ready',
      threadId: request.message.id
    })
    expect(answer.payload).toBeNull()
    return answer
  }

  it.each(['batch', 'member'])(
    'keeps the reply check for a thread-only answer in a %s notice',
    (shape) => {
      const answer = threadOnlyAnswer()
      const batch = structuredMailBatchSource({
        db: db!,
        mailboxHandle: MAILBOX,
        sessionId: MAILBOX,
        dispatchId: null,
        batch: [answer],
        senderSnapshot: () => ({ name: 'sender', agent: null })
      })
      const from = shape === 'batch' ? batch.from : batch.memberSources().get(answer.id)!
      expect(promptMeta({ ...person, from }, HERMES_ACP_DIALECT)).toBeUndefined()
    }
  )

  /** The card a chat with no linked thread gets for mail folded together. */
  function foldedCard(
    rows: MessageRow[],
    mailboxHandle = MAILBOX,
    sessionId = MAILBOX
  ): AgentJournalMessageItem {
    const card = structuredMailBatchMessage({
      db: db!,
      mailboxHandle,
      sessionId,
      dispatchId: null,
      cliCommand: 'orca',
      senderSnapshot: () => ({ name: 'sender', agent: null }),
      conversationPlace: () => null,
      members: rows.map((message) => ({ message, followUp: undefined }))
    })
    expect(orchestrationMailNotice(card?.from)?.messages).toHaveLength(rows.length)
    expect(isConversationReport(card!)).toBe(false)
    return card!
  }

  it.each([
    ["a thread-only answer and another sender's status", 'term_worker', true, undefined],
    ["a thread-only answer and its sender's own status", 'term_bot', true, undefined],
    ['only statuses', 'term_worker', false, QUIET]
  ])('reads a card folding %s', (_name, sender, answered, expected) => {
    const answer = threadOnlyAnswer()
    const status = (from: string) =>
      db!.messages.insertMessage({ from, to: MAILBOX, type: 'status', subject: 'Working' })
    const card = foldedCard([answered ? answer : status('term_bot'), status(sender)])
    expect(promptMeta(card, HERMES_ACP_DIALECT)).toEqual(expected)
  })

  it.each([
    ['reports from a worker its thread started and another worker', 'connector', undefined],
    ['reports from workers Orca turns started', undefined, QUIET]
  ] as const)('reads a card folding %s', (_name, turnSource, expected) => {
    db = new OrchestrationDb(':memory:')
    const run = db.runs.createRun({
      objective: 'work',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: null
    })
    const report = (from: string, source?: 'connector') => {
      const task = db!.tasks.createTask({ runId: run.id, spec: from })
      const dispatch = db!.dispatches.createDispatchContext({
        taskId: task.id,
        assigneeHandle: from,
        creator: {
          kind: 'terminal',
          handle: 'term_coordinator',
          ...(source ? { turnSource: source } : {})
        },
        maxDepth: Number.MAX_SAFE_INTEGER
      })
      return db!.messages.insertMessage({
        runId: run.id,
        from,
        to: `run:${run.id}`,
        type: 'worker_done',
        subject: 'Done',
        payload: JSON.stringify({ taskId: task.id, dispatchId: dispatch.id, outcome: 'succeeded' }),
        senderDispatchId: dispatch.id
      })
    }
    const card = foldedCard([report('term_a', turnSource), report('term_b')], `run:${run.id}`)
    expect(promptMeta(card, HERMES_ACP_DIALECT)).toEqual(expected)
  })

  it('keeps the reply check when only the mail after a coordinator rebind reports to a thread', () => {
    db = new OrchestrationDb(':memory:')
    const worker = 'orca_session_id:22222222-2222-4222-8222-222222222222'
    const workerSession = parseOrcaSessionAddress(worker)
    const run = db.runs.createRun({
      objective: 'thread work',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: null
    })
    const task = db.tasks.createTask({ runId: run.id, spec: 'lead' })
    db.dispatches.createDispatchContext({
      taskId: task.id,
      assigneeHandle: worker,
      creator: { kind: 'terminal', handle: 'term_coordinator', turnSource: 'connector' },
      maxDepth: Number.MAX_SAFE_INTEGER
    })
    const led = db.runs.createRun({
      objective: 'led by the worker',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: workerSession
    })
    db.db.prepare('UPDATE runs SET updated_at = ? WHERE id = ?').run('2026-01-02 00:00:00', led.id)
    const rows = ['2026-01-01 00:00:00', '2026-01-03 00:00:00'].map((createdAt) => {
      const { id } = db!.messages.insertMessage({
        runId: run.id,
        from: `run:${led.id}`,
        to: `run:${run.id}`,
        type: 'status',
        subject: 'Working'
      })
      db!.db.prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(createdAt, id)
      return db!.inbox.getMessageById(id)!
    })
    const alone = structuredMailSource({
      db,
      mailboxHandle: `run:${run.id}`,
      sessionId: MAILBOX,
      dispatchId: null,
      batch: [rows[1]!],
      senderSnapshot: () => ({ name: 'sender', agent: null })
    })
    expect(isConversationReport({ ...person, from: alone })).toBe(true)
    expect(promptMeta(foldedCard(rows, `run:${run.id}`), HERMES_ACP_DIALECT)).toBeUndefined()
  })

  it("keeps the reply check for the notice that a thread's ask inside older mail got no answer", () => {
    db = new OrchestrationDb(':memory:')
    const outer = db.messages.insertMessage({
      from: 'term_bot',
      to: MAILBOX,
      type: 'question',
      subject: 'Older mail'
    })
    const ask = db.botRequests.admitBotRequest({
      rootKey: 'root',
      fromBotId: 'reader',
      toBotId: 'peer',
      purpose: 'question',
      depth: 1,
      record: JSON.stringify({ askedInConversation: MAILBOX }),
      message: {
        from: MAILBOX,
        to: 'term_bot',
        type: 'question',
        subject: 'Ready?',
        threadId: outer.id
      }
    })
    if (ask.kind !== 'sent') {
      throw new Error('Expected a new request')
    }
    const notice = db.messages.insertMessage({
      from: 'term_bot',
      to: MAILBOX,
      subject: 'Re: Ready?',
      threadId: outer.id,
      replyTo: ask.message.id,
      payload: botRequestNoticePayload(ask.message.id)
    })
    const status = db.messages.insertMessage({
      from: 'term_worker',
      to: MAILBOX,
      type: 'status',
      subject: 'Working'
    })
    expect(promptMeta(foldedCard([notice, status]), HERMES_ACP_DIALECT)).toBeUndefined()
  })

  it.each(['escalation', 'status'] as const)(
    "keeps the reply check for a worker's %s folded with a status in a group room",
    (type) => {
      db = new OrchestrationDb(':memory:')
      const rows = [type, 'status' as const].map((each) =>
        db!.messages.insertMessage({
          from: 'term_worker',
          to: MAILBOX,
          type: each,
          subject: 'Note'
        })
      )
      const card = foldedCard(rows, MAILBOX, 'bot-group-member-1')
      expect(promptMeta(card, HERMES_ACP_DIALECT)).toBeUndefined()
    }
  )

  it('sends nothing new to an agent that never asked for it', () => {
    expect(promptMeta(mail({ from: 'term_worker', type: 'status' }), GENERIC_ACP_DIALECT)).toBe(
      undefined
    )
  })

  it("keeps a dialect's prompt identity beside it", () => {
    expect(
      promptMeta(mail({ from: 'term_worker', type: 'status' }), HERMES_ACP_DIALECT, true)
    ).toEqual({ promptId: 'p1', requestId: 'p1', ...QUIET })
  })
})
