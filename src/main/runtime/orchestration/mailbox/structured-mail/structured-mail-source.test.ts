import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import {
  structuredMailBatchSource,
  structuredMailMessage,
  structuredMailSource
} from './structured-mail-source'
import { AGENT_STATUS_RULE } from '../../../../../shared/orchestration/mailbox/agent-status-rule'
import { BOT_ITEM_MAIL_SENDER } from '../../../../../shared/bots/bot-item-mail-sender'
import type { AgentMessageSource } from '../../../../../shared/agent-session/journal/agent-session-message-source'
import type { ChatMailPlace } from '../../../../../shared/connectors/external-conversation-link'
import { isConversationReport } from '../../../../external-conversations/external-conversation-turn-opener'
import type { DispatchStatus, MessageRow } from '../../db/orchestration-records'

describe('structured mail conversation routing', () => {
  let db: OrchestrationDb
  afterEach(() => db?.close())

  function deliveredAfter(status: DispatchStatus, turnSource?: 'connector') {
    db = new OrchestrationDb(':memory:')
    const run = db.createRun({
      objective: 'thread work',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: null
    })
    const task = db.createTask({ runId: run.id, spec: 'work' })
    const dispatch = db.createDispatchContext({
      taskId: task.id,
      assigneeHandle: 'term_worker',
      creator: {
        kind: 'terminal',
        handle: 'term_coordinator',
        ...(turnSource ? { turnSource } : {})
      },
      maxDepth: Number.MAX_SAFE_INTEGER
    })
    const message = db.insertMessage({
      runId: run.id,
      from: 'term_worker',
      to: `run:${run.id}`,
      subject: 'Usage limit',
      type: 'escalation',
      senderDispatchId: dispatch.id
    })
    // Delivery can be held past settlement, so the Dispatch's state at delivery is arbitrary.
    db.db.prepare('UPDATE dispatch_contexts SET status = ? WHERE id = ?').run(status, dispatch.id)
    const from = structuredMailSource({
      db,
      mailboxHandle: `run:${run.id}`,
      dispatchId: null,
      batch: [message],
      senderSnapshot: () => ({ name: 'worker', agent: null })
    })
    return isConversationReport({ kind: 'message', role: 'user', blocks: [], from })
  }

  const statuses: DispatchStatus[] = [
    'pending',
    'dispatched',
    'completed',
    'failed',
    'circuit_broken'
  ]

  it.each(statuses)(
    'routes mail from a connector-started Dispatch to its thread when %s',
    (status) => {
      expect(deliveredAfter(status, 'connector')).toBe(true)
    }
  )

  it('keeps mail from an Orca-started Dispatch in Orca', () => {
    expect(deliveredAfter('failed')).toBe(false)
  })
})

it("sends the owner's answer to an item question a thread asked back to that thread, and only Orca's item mail", () => {
  const db = new OrchestrationDb(':memory:')
  const asker = 'orca_session_id:11111111-1111-4111-8111-111111111111'
  const other = 'orca_session_id:22222222-2222-4222-8222-222222222222'
  try {
    const answersThere = (
      from: string,
      askedInConversation: string | undefined,
      sessionId = asker
    ) => {
      const message = db.insertMessage({
        from,
        ...(from === 'orca:items' ? { orcaAuthored: 'item-mail' as const } : {}),
        to: sessionId,
        subject: 'Item #4 answered',
        type: 'status',
        payload: JSON.stringify({
          botItems: [],
          ...(askedInConversation ? { askedInConversation } : {})
        })
      })
      const source = structuredMailSource({
        db,
        mailboxHandle: sessionId,
        dispatchId: null,
        batch: [message],
        senderSnapshot: () => ({ name: 'Items', agent: null }),
        sessionId
      })
      return isConversationReport({ kind: 'message', role: 'user', blocks: [], from: source })
    }

    expect(answersThere('orca:items', asker)).toBe(true)
    // Another chat reading it, item mail no thread asked, and anyone else's payload stay in Orca.
    expect(answersThere('orca:items', asker, other)).toBe(false)
    expect(answersThere('orca:items', undefined)).toBe(false)
    expect(answersThere(other, asker)).toBe(false)
  } finally {
    db.close()
  }
})

it.each([
  ['answer first', true],
  ['other first', false]
])(
  'everyMemberSource preserves message-specific historicalAnswerSender identity (%s)',
  (_label, answerFirst) => {
    const db = new OrchestrationDb(':memory:')
    try {
      const coordSession = testOrcaSessionId('11111111-1111-4111-8111-111111111111')
      const run = db.createRun({
        objective: 'historical answer',
        coordinatorHandle: `orca_session_id:${coordSession}`,
        coordinatorPaneKey: null,
        coordinatorOrcaSessionId: coordSession
      })
      const task = db.createTask({ runId: run.id, spec: 'work' })
      const dispatch = db.createDispatchContext({
        taskId: task.id,
        assigneeHandle: 'term_worker',
        creator: { kind: 'terminal', handle: `orca_session_id:${coordSession}` },
        maxDepth: Number.MAX_SAFE_INTEGER
      })
      const { question } = db.createQuestion({
        runId: run.id,
        dispatchId: dispatch.id,
        askerHandle: 'term_worker',
        question: 'which?'
      })
      const threadId = question.message_id
      const { message: answerMsg } = db.answerQuestion({
        messageId: threadId,
        runId: run.id,
        body: 'option A',
        consumerGeneration: run.consumer_generation
      })
      const mailbox = `dispatch:${dispatch.id}`
      const otherMsg = db.insertMessage({
        runId: run.id,
        from: `run:${run.id}`,
        to: mailbox,
        subject: 'note',
        type: 'status',
        threadId
      })
      // Both messages predate run.updated_at and share identical timestamps and thread_id.
      const earlier = '2020-01-01 00:00:00'
      const later = '2099-01-01 00:00:00'
      db.db
        .prepare('UPDATE messages SET created_at = ? WHERE id IN (?, ?)')
        .run(earlier, answerMsg.id, otherMsg.id)
      db.db.prepare('UPDATE runs SET updated_at = ? WHERE id = ?').run(later, run.id)

      const a = db.getMessageById(answerMsg.id)!
      const b = db.getMessageById(otherMsg.id)!
      const ordered = answerFirst ? [a, b] : [b, a]
      const baseInput = {
        db,
        mailboxHandle: mailbox,
        dispatchId: dispatch.id,
        senderSnapshot: () => ({ name: 'coord', agent: null })
      }
      const memberSources: ReturnType<typeof structuredMailSource>[] = []
      structuredMailBatchSource({ ...baseInput, batch: ordered }).everyMemberSource((source) => {
        memberSources.push(source)
        return true
      })
      const singletons = ordered.map((message) =>
        structuredMailSource({ ...baseInput, batch: [message] })
      )
      expect(singletons[0]!.senders[0]!.party.orcaSessionId).not.toBe(
        singletons[1]!.senders[0]!.party.orcaSessionId
      )
      expect(memberSources).toEqual(singletons)
    } finally {
      db.close()
    }
  }
)

describe('structured mail wake notes', () => {
  let db: OrchestrationDb
  const readerSession = testOrcaSessionId('33333333-3333-4333-8333-333333333333')
  const readerHandle = `orca_session_id:${readerSession}`
  const peerHandle = `orca_session_id:${testOrcaSessionId('44444444-4444-4444-8444-444444444444')}`
  const threadPlace = 'Slack #release-check'

  afterEach(() => db?.close())

  function renderNote(
    message: MessageRow,
    options?: { mailboxHandle?: string; bound?: boolean }
  ): { note: string; answersThere: boolean } {
    const bound = options?.bound ?? true
    const { body } = structuredMailMessage({
      db,
      mailboxHandle: options?.mailboxHandle ?? readerHandle,
      dispatchId: null,
      message,
      cliCommand: 'orca',
      senderSnapshot: () => ({ name: 'helper', agent: null }),
      followUp: undefined,
      sessionId: readerSession,
      conversationPlace: bound
        ? (from: AgentMessageSource): ChatMailPlace => ({
            place: threadPlace,
            answersThere: isConversationReport({ kind: 'message', role: 'user', blocks: [], from })
          })
        : () => null
    })
    const block = body.blocks[0]
    const text = block?.type === 'text' ? block.text : ''
    const marker = `\n${'─'.repeat(60)}\n\n`
    const at = text.lastIndexOf(marker)
    return {
      note: at === -1 ? '' : text.slice(at + marker.length),
      answersThere: isConversationReport(body)
    }
  }

  function insertItemMail(numbers: readonly number[], askedInConversation?: string): MessageRow {
    return db.insertMessage({
      from: BOT_ITEM_MAIL_SENDER,
      orcaAuthored: 'item-mail',
      to: readerHandle,
      subject: 'Your owner commented (item 17)',
      body: 'Please attach the summary page.',
      type: 'status',
      payload: JSON.stringify({
        botItems: numbers.map((number, index) => ({
          uid: `item-${number}`,
          number,
          eventId: `ev_${index + 1}`,
          kind: index === 0 ? 'commented' : 'status'
        })),
        ...(askedInConversation ? { askedInConversation } : {})
      })
    })
  }

  it('pins item mail notes for thread-asked, bound non-thread, unbound, and multi-item mail while keeping routing', () => {
    db = new OrchestrationDb(':memory:')

    // Thread-asked question answered on an item: answers on the item (with files) and routes outcome to the thread.
    const threadAsked = renderNote(insertItemMail([17, 17], readerSession))
    expect(threadAsked.answersThere).toBe(true)
    expect(threadAsked.note).toBe(
      `[Orca: answer on item 17 with \`orca bot item comment 17 --text '...'\`, attaching any files with \`--file <path>\` on that comment. Your final message goes to ${threadPlace} with the outcome.]`
    )

    // Bound chat, item mail not answering a thread question: answers on the item, final message stays in Orca.
    const boundPlain = renderNote(insertItemMail([17]))
    expect(boundPlain.answersThere).toBe(false)
    expect(boundPlain.note).toBe(
      `[Orca: answer on item 17 with \`orca bot item comment 17 --text '...'\`, attaching any files with \`--file <path>\` on that comment. This mail did not come from ${threadPlace}, so your final message stays in Orca.]`
    )

    // Unbound chat: still directs answer and files to the item.
    const unboundSingle = renderNote(insertItemMail([17]), { bound: false })
    expect(unboundSingle.answersThere).toBe(false)
    expect(unboundSingle.note).toBe(
      `[Orca: answer on item 17 with \`orca bot item comment 17 --text '...'\`, attaching any files with \`--file <path>\` on that comment.]`
    )

    // Multiple items or missing item number: falls back to generic item placeholder.
    const multiItem = renderNote(insertItemMail([17, 18]), { bound: false })
    expect(multiItem.note).toBe(
      `[Orca: answer on the item with \`orca bot item comment <n> --text '...'\`, attaching any files with \`--file <path>\` on that comment.]`
    )
    const emptyPayload = renderNote(insertItemMail([]), { bound: false })
    expect(emptyPayload.note).toBe(
      `[Orca: answer on the item with \`orca bot item comment <n> --text '...'\`, attaching any files with \`--file <path>\` on that comment.]`
    )
  })

  it('keeps thread-routed peer answer mail notes unchanged', () => {
    db = new OrchestrationDb(':memory:')
    const asked = db.admitBotRequest({
      rootKey: 'root-thread-ask',
      fromBotId: 'agent-reader',
      toBotId: 'agent-peer',
      purpose: 'question',
      depth: 1,
      record: JSON.stringify({ askedInConversation: readerSession }),
      message: {
        from: readerHandle,
        to: peerHandle,
        subject: 'Check release notes',
        type: 'question'
      }
    })
    expect(asked.kind).toBe('sent')
    const requestId = asked.kind === 'sent' ? asked.message.id : ''
    const reply = db.insertMessage({
      from: peerHandle,
      to: readerHandle,
      subject: 'Re: Check release notes',
      body: 'Ready to ship.',
      type: 'status',
      payload: JSON.stringify({ botAnswer: true, requestId })
    })

    const result = renderNote(reply)
    expect(result.answersThere).toBe(true)
    expect(result.note).toBe(
      `[Orca: your final message and \`orca bot reply\` (with any files) go to ${threadPlace}.]`
    )
  })

  it('keeps worker mail notes unchanged for thread-started and Orca-started dispatches', () => {
    db = new OrchestrationDb(':memory:')
    const run = db.createRun({
      objective: 'verify release',
      coordinatorHandle: readerHandle,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: readerSession
    })
    const mailboxHandle = `run:${run.id}`
    const makeWorkerReport = (turnSource?: 'connector') => {
      const task = db.createTask({ runId: run.id, spec: 'check' })
      const assigneeHandle = turnSource ? 'term_thread_worker' : 'term_orca_worker'
      const dispatch = db.createDispatchContext({
        taskId: task.id,
        assigneeHandle,
        creator: {
          kind: 'session',
          orcaSessionId: readerSession,
          ...(turnSource ? { turnSource } : {})
        },
        maxDepth: Number.MAX_SAFE_INTEGER
      })
      return db.insertMessage({
        runId: run.id,
        from: assigneeHandle,
        to: mailboxHandle,
        subject: 'Done',
        body: 'Checks passed.',
        type: 'worker_done',
        payload: JSON.stringify({ dispatchId: dispatch.id }),
        senderDispatchId: dispatch.id
      })
    }

    const threadWorker = renderNote(makeWorkerReport('connector'), { mailboxHandle })
    expect(threadWorker.answersThere).toBe(true)
    expect(threadWorker.note).toBe(
      `[Orca: your final message and \`orca bot reply\` (with any files) go to ${threadPlace}.]`
    )

    const orcaWorker = renderNote(makeWorkerReport(), { mailboxHandle })
    expect(orcaWorker.answersThere).toBe(false)
    expect(orcaWorker.note).toBe(
      `[Agent mail. ${AGENT_STATUS_RULE}]\n[Orca: this mail did not come from ${threadPlace}, so your final message stays in Orca.]`
    )
  })

  it('keeps peer agent mail notes unchanged on bound and unbound chats', () => {
    db = new OrchestrationDb(':memory:')
    const peerQuestion = db.insertMessage({
      from: peerHandle,
      to: readerHandle,
      subject: 'Need a quick look',
      body: 'Can you confirm the rollout window?',
      type: 'question'
    })

    const boundPeer = renderNote(peerQuestion, { bound: true })
    expect(boundPeer.answersThere).toBe(false)
    expect(boundPeer.note).toBe(
      `[Agent mail. ${AGENT_STATUS_RULE}]\n[Orca: this mail did not come from ${threadPlace}, so your final message stays in Orca.]`
    )

    const unboundPeer = renderNote(peerQuestion, { bound: false })
    expect(unboundPeer.answersThere).toBe(false)
    expect(unboundPeer.note).toBe(`[Agent mail. ${AGENT_STATUS_RULE}]`)
  })
})
