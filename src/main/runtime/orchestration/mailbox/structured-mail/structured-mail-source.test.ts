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
import { structuredMailBatchMessage } from './structured-mail-batch'
import { storedMessageBody } from '../../../../native-chat/agent-session-journal/durable-rows/journal-storage-schema'
import { readAgentMessageSource } from '../../../../../shared/agent-session/journal/agent-session-message-source'
import { agentMessageDisplayText } from '../../../../../shared/agent-session/view/messages/agent-message-display-text'
import { foldedMailCard } from '../../../../../shared/agent-session/view/messages/folded-mail-card'
import { AGENT_STATUS_RULE } from '../../../../../shared/orchestration/mailbox/agent-status-rule'
import { BOT_ITEM_MAIL_SENDER } from '../../../../../shared/bots/items/bot-item-mail-sender'
import type { AgentMessageSource } from '../../../../../shared/agent-session/journal/agent-session-message-source'
import type { ChatMailPlace } from '../../../../../shared/connectors/external-conversation-link'
import {
  isConversationReport,
  openerAnswerDeliveryId
} from '../../../../external-conversations/external-conversation-turn-opener'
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
  const itemAnswer =
    "if this needs an answer, give it on the item with `orca bot item comment <n> --text '...'`, attaching any files with `--file <path>` on that comment."
  const staysInOrca = `this mail did not come from ${threadPlace}, so your final message stays in Orca.`
  const threadReply = `[Orca: your final message and \`orca bot reply\` (with any files) go to ${threadPlace}.]`

  afterEach(() => db?.close())

  const itemMail = (kind: 'commented' | 'status', askedInConversation?: string) => ({
    message: db.insertMessage({
      from: BOT_ITEM_MAIL_SENDER,
      orcaAuthored: 'item-mail',
      to: readerHandle,
      subject: kind === 'status' ? 'Owner marked Done (item 17)' : 'Owner commented (item 17)',
      body: kind === 'status' ? 'If nothing needs doing, stay silent.' : 'Please attach the page.',
      type: 'status',
      payload: JSON.stringify({
        botItems: [{ uid: 'item-17', number: 17, eventId: 'ev_1', kind }],
        ...(askedInConversation ? { askedInConversation } : {})
      })
    })
  })

  const peerAnswer = () => {
    const asked = db.admitBotRequest({
      rootKey: 'root-thread-ask',
      fromBotId: 'agent-reader',
      toBotId: 'agent-peer',
      purpose: 'question',
      depth: 1,
      record: JSON.stringify({ askedInConversation: readerSession }),
      message: { from: readerHandle, to: peerHandle, subject: 'Check notes', type: 'question' }
    })
    return {
      message: db.insertMessage({
        from: peerHandle,
        to: readerHandle,
        subject: 'Re: Check notes',
        body: 'Ready.',
        type: 'status',
        payload: JSON.stringify({
          botAnswer: true,
          requestId: asked.kind === 'sent' ? asked.message.id : ''
        })
      })
    }
  }

  const workerReport = (turnSource?: 'connector') => {
    const run = db.createRun({
      objective: 'verify release',
      coordinatorHandle: readerHandle,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: readerSession
    })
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
    const mailboxHandle = `run:${run.id}`
    return {
      mailboxHandle,
      message: db.insertMessage({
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
  }

  const peerQuestion = () => ({
    message: db.insertMessage({
      from: peerHandle,
      to: readerHandle,
      subject: 'Need a quick look',
      body: 'Confirm rollout window?',
      type: 'question'
    })
  })

  it.each<
    readonly [
      string,
      () => { message: MessageRow; mailboxHandle?: string },
      boolean,
      boolean,
      string
    ]
  >([
    [
      'item mail answering a thread ask',
      () => itemMail('commented', readerSession),
      true,
      true,
      `[Orca: ${itemAnswer} Your final message goes to ${threadPlace} with the outcome.]`
    ],
    [
      'item mail on a bound chat without a thread ask',
      () => itemMail('commented'),
      true,
      false,
      `[Orca: ${itemAnswer} This mail did not come from ${threadPlace}, so your final message stays in Orca.]`
    ],
    [
      'non-comment item mail (owner close) on an unbound chat',
      () => itemMail('status'),
      false,
      false,
      `[Orca: ${itemAnswer}]`
    ],
    ['thread-routed peer answer mail', peerAnswer, true, true, threadReply],
    ['connector-started worker report', () => workerReport('connector'), true, true, threadReply],
    [
      'Orca-started worker report on a bound chat',
      () => workerReport(),
      true,
      false,
      `[Agent mail. ${AGENT_STATUS_RULE}]\n[Orca: ${staysInOrca}]`
    ],
    [
      'peer agent mail on a bound chat',
      peerQuestion,
      true,
      false,
      `[Agent mail. ${AGENT_STATUS_RULE}]\n[Orca: ${staysInOrca}]`
    ],
    [
      'peer agent mail on an unbound chat',
      peerQuestion,
      false,
      false,
      `[Agent mail. ${AGENT_STATUS_RULE}]`
    ]
  ])('pins note and routing for %s', (_name, setup, bound, answersThere, note) => {
    db = new OrchestrationDb(':memory:')
    const { message, mailboxHandle } = setup()
    const { body } = structuredMailMessage({
      db,
      mailboxHandle: mailboxHandle ?? readerHandle,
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
    const text = body.blocks[0]?.type === 'text' ? body.blocks[0].text : ''
    const marker = `\n${'─'.repeat(60)}\n\n`
    const at = text.lastIndexOf(marker)
    expect(isConversationReport(body)).toBe(answersThere)
    expect(at === -1 ? '' : text.slice(at + marker.length)).toBe(note)
  })
})

describe('structured mail answerDeliveryId coalescing', () => {
  let db: OrchestrationDb | null = null
  afterEach(() => {
    db?.close()
    db = null
  })

  function batchFor(deliveryIds: readonly (string | undefined)[], sameWorker = false) {
    db?.close()
    db = new OrchestrationDb(':memory:')
    const run = db.createRun({
      objective: 'thread work',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: null
    })
    const messages = deliveryIds.map((answerDeliveryId, index) => {
      const task = db!.createTask({ runId: run.id, spec: `work-${index}` })
      const handle = sameWorker ? 'term_worker_shared' : `term_worker_${index}`
      const dispatch = db!.createDispatchContext({
        taskId: task.id,
        assigneeHandle: handle,
        creator: {
          kind: 'terminal',
          handle: 'term_coordinator',
          turnSource: 'connector',
          ...(answerDeliveryId ? { answerDeliveryId } : {})
        },
        maxDepth: Number.MAX_SAFE_INTEGER
      })
      const message = db!.insertMessage({
        runId: run.id,
        from: handle,
        to: `run:${run.id}`,
        subject: `Done ${index}`,
        type: 'worker_done',
        payload: JSON.stringify({ taskId: task.id, dispatchId: dispatch.id, outcome: 'succeeded' }),
        senderDispatchId: dispatch.id
      })
      db!.db
        .prepare(`UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?`)
        .run(dispatch.id)
      return message
    })
    return {
      messages,
      ...structuredMailBatchSource({
        db,
        mailboxHandle: `run:${run.id}`,
        dispatchId: null,
        batch: messages,
        senderSnapshot: (sender) => ({ name: sender.address, agent: null })
      })
    }
  }

  const conversation = { source: 'slack', externalId: 'T1:C1:1712.1:UBOT' }

  it('carries answerDeliveryId when every coalesced worker finished the same delivery', () => {
    const result = batchFor(['d-same', 'd-same'])
    const members = result.memberSources()
    expect(
      openerAnswerDeliveryId(
        { kind: 'message', role: 'user', blocks: [], from: result.from },
        conversation
      )
    ).toBe('d-same')
    expect(members.get(result.messages[0]!.id)?.senders[0]?.answerDeliveryId).toBe('d-same')
    expect(members.get(result.messages[1]!.id)?.senders[0]?.answerDeliveryId).toBe('d-same')
  })

  it('fails closed when coalesced workers came from different deliveries (different or same handle)', () => {
    const differentWorkers = batchFor(['d-teammate', 'd-owner'], false)
    const differentMembers = differentWorkers.memberSources()
    expect(
      openerAnswerDeliveryId(
        { kind: 'message', role: 'user', blocks: [], from: differentWorkers.from },
        conversation
      )
    ).toBeUndefined()
    expect(
      differentMembers.get(differentWorkers.messages[0]!.id)?.senders[0]?.answerDeliveryId
    ).toBe('d-teammate')
    expect(
      differentMembers.get(differentWorkers.messages[1]!.id)?.senders[0]?.answerDeliveryId
    ).toBe('d-owner')

    const sameWorker = batchFor(['d-teammate', 'd-owner'], true)
    const sameMembers = sameWorker.memberSources()
    expect(
      openerAnswerDeliveryId(
        { kind: 'message', role: 'user', blocks: [], from: sameWorker.from },
        conversation
      )
    ).toBeUndefined()
    expect(sameMembers.get(sameWorker.messages[0]!.id)?.senders[0]?.answerDeliveryId).toBe(
      'd-teammate'
    )
    expect(sameMembers.get(sameWorker.messages[1]!.id)?.senders[0]?.answerDeliveryId).toBe(
      'd-owner'
    )
  })

  it('fails closed when any coalesced worker has no delivery id', () => {
    const result = batchFor(['d-teammate', undefined], true)
    const members = result.memberSources()
    expect(
      openerAnswerDeliveryId(
        { kind: 'message', role: 'user', blocks: [], from: result.from },
        conversation
      )
    ).toBeUndefined()
    expect(members.get(result.messages[0]!.id)?.senders[0]?.answerDeliveryId).toBe('d-teammate')
    expect(members.get(result.messages[1]!.id)?.senders[0]?.answerDeliveryId).toBeUndefined()
  })
})

it('keeps each message with the worker that sent it when a reused terminal shares one address', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const run = db.createRun({
      objective: 'reused terminal',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: null
    })
    const names = new Map<string, string>()
    const send = (name: string, subject: string) => {
      const task = db.createTask({ runId: run.id, spec: subject })
      const dispatch = db.createDispatchContext({
        taskId: task.id,
        assigneeHandle: 'term_shared',
        creator: { kind: 'terminal', handle: 'term_coordinator' },
        maxDepth: Number.MAX_SAFE_INTEGER
      })
      names.set(dispatch.id, name)
      const message = db.insertMessage({
        runId: run.id,
        from: 'term_shared',
        to: `run:${run.id}`,
        subject,
        body: `${subject} body`,
        senderDispatchId: dispatch.id
      })
      db.db
        .prepare(`UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?`)
        .run(dispatch.id)
      return message
    }
    const messages = [send('Docs worker', 'Docs ready'), send('Tests worker', 'Tests pass')]
    const written = structuredMailBatchMessage({
      db,
      mailboxHandle: `run:${run.id}`,
      dispatchId: null,
      cliCommand: 'orca',
      members: messages.map((message) => ({ message, followUp: undefined })),
      senderSnapshot: (_party, reportedDispatchId) => ({
        name: names.get(reportedDispatchId ?? '') ?? null,
        agent: null
      })
    })!
    const stored = storedMessageBody.parse(JSON.parse(JSON.stringify(written)))
    const from = readAgentMessageSource(stored.from)!
    const card = foldedMailCard(written.blocks, from)!

    expect(card.items.map(({ subject, sender }) => [subject, sender.name])).toEqual([
      ['Docs ready', 'Docs worker'],
      ['Tests pass', 'Tests worker']
    ])
    expect(card.singleSender).toBe(false)
    const text = agentMessageDisplayText(written.blocks, from)
    expect(text).toContain('**Docs worker**')
    expect(text).toContain('**Tests worker**')
  } finally {
    db.close()
  }
})
