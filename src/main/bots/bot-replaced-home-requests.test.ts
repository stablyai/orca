import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  formatOrcaSessionAddress,
  type OrcaSessionId
} from '../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address-test-fixture'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { Bot } from '../../shared/bot-types'
import type { StructuredSendAnswer } from '../native-chat/agent-session-journal/submissions/journal-mail-observation'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { StructuredSessionMail } from '../runtime/orchestration/mailbox/routing/structured-session-mail'
import { OrchestrationStructuredMailboxPointerDelivery } from '../runtime/orchestration/mailbox/structured-pointer/structured-mailbox-pointer-delivery'
import { dropUnreadBotRequests } from '../runtime/rpc/methods/orchestration/messaging/bot-request-outcome'
import { handOverReplacedBotChatRuns } from './bot-chat-replacement'

const OLD_HOME = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c1301')
const NEW_HOME = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c1302')

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handover reads only these fields.
const bot = { id: 'helper', name: 'Helper', chatSessionId: OLD_HOME } as unknown as Bot

let db: OrchestrationDb
let asker: string
let home: OrcaSessionId
let cards: Map<string, StructuredSendAnswer>
let sends: { sessionId: string; operationId: string }[]
let bodies: Map<string, AgentJournalMessageItem>
let delivery: OrchestrationStructuredMailboxPointerDelivery<never>
let runtime: OrcaRuntimeService

beforeEach(() => {
  db = new OrchestrationDb(':memory:')
  // A Run's mailbox needs no session record, so a sender told of a drop would show here.
  asker = `run:${
    db.createRun({
      objective: 'asker',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c1300')
    }).id
  }`
  home = OLD_HOME
  cards = new Map()
  sends = []
  bodies = new Map()
  const observe = async (_sessionId: string, operationId: string) =>
    cards.get(operationId) ?? ({ kind: 'absent' } as const)
  delivery = new OrchestrationStructuredMailboxPointerDelivery({
    getDb: () => db,
    getMessageWaiters: () => undefined,
    // The replaced Home is closed, so only the current one takes mail.
    resolveStructuredTarget: (mailbox) =>
      mailbox === formatOrcaSessionAddress(home) ? { sessionId: home, dispatchId: null } : null,
    unresolvedCustody: () => 'elsewhere',
    getCliCommand: () => 'orca',
    senderSnapshot: () => ({ name: 'Asker', agent: null }),
    host: {
      send: async ({ sessionId, operationId, body }) => {
        sends.push({ sessionId, operationId })
        bodies.set(operationId, body)
        cards.set(operationId, { kind: 'waiting' })
        return { kind: 'queued' }
      },
      observe,
      observeMail: async (attempt) => ({
        epoch: '',
        state: await observe(attempt.session_id, attempt.operation_id),
        body: bodies.get(attempt.operation_id) ?? null,
        withdrawal: cards.get(attempt.operation_id)?.kind === 'withdrawn' ? 'system' : 'unknown'
      }),
      withdraw: async (_sessionId, operationId) => {
        const card = cards.get(operationId)
        if (card?.kind === 'unreadable') {
          return card
        }
        const withdrawn = { kind: 'withdrawn' } as const
        cards.set(operationId, withdrawn)
        return withdrawn
      },
      wakeQueue: () => {},
      currentFence: () => 1,
      watchJournal: () => () => {}
    }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow runtime for the replacement path.
  runtime = {
    ensureStructuredAgentSessionHost: async () => {},
    bots: { list: () => [bot] },
    getExistingOrchestrationDb: () => db,
    getOrchestrationDb: () => db,
    listAutomations: () => [],
    notifyMessageArrived: (to: string) => void delivery.deliverForHandle(to),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: settling moved mail reads only the delivery.
    structuredSessionMail: new StructuredSessionMail({
      getPointerDelivery: () => delivery
    } as never),
    orchestrationSenderNames: {
      sender: () => ({ name: 'Helper', party: { orcaSessionId: null } })
    },
    getLiveTerminalPaneKey: () => null
  } as unknown as OrcaRuntimeService
})

// Deliveries a test started read `db`, `home` and `cards`, so they end before the next test's.
afterEach(async () => {
  await Promise.all([OLD_HOME, NEW_HOME].map((id) => settled(id)))
  db.close()
})

const settled = (sessionId: OrcaSessionId) =>
  delivery.deliverRestoredForHandle(formatOrcaSessionAddress(sessionId))

function request(id: string, to: OrcaSessionId, purpose: 'handoff' | 'question'): string {
  db.admitBotRequest({
    rootKey: id,
    fromBotId: 'asker',
    toBotId: bot.id,
    purpose,
    depth: 1,
    record: JSON.stringify({
      fromBotId: 'asker',
      fromBotName: 'Asker',
      toBotId: bot.id,
      toBotName: bot.name,
      purpose,
      depth: 1,
      askers: [],
      request: null,
      conversation: null
    }),
    message: {
      id,
      from: asker,
      to: formatOrcaSessionAddress(to),
      subject: `Subject of ${id}`,
      type: purpose
    }
  })
  return id
}

async function replaceHome(next: OrcaSessionId): Promise<void> {
  const replaced = home
  home = next
  await handOverReplacedBotChatRuns(runtime, bot, replaced, next)
  await dropUnreadBotRequests(runtime, bot.id, 'new-chat', replaced)
}

const mailTo = (sessionId: OrcaSessionId) =>
  db.getAllMessagesForHandle(formatOrcaSessionAddress(sessionId))

const askerTold = () => db.getAllMessagesForHandle(asker).map(({ body }) => body)

it('moves a replaced Home Chat its open requests once, telling no sender', async () => {
  const read = request('msg_read', OLD_HOME, 'handoff')
  db.markAsReadAndDelivered([read], { kind: 'session', sessionId: OLD_HOME })
  const pointed = request('msg_pointed', OLD_HOME, 'question')
  db.markAsDelivered([pointed], formatOrcaSessionAddress(OLD_HOME))
  const answered = request('msg_answered', OLD_HOME, 'handoff')
  db.recordBotAnswer(answered)
  const otherChat = request(
    'msg_side',
    testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c1303'),
    'handoff'
  )

  await replaceHome(NEW_HOME)

  expect(askerTold()).toEqual([])
  expect([read, pointed].map((id) => db.getBotRequestOutcome(id))).toEqual([null, null])
  const [readRow, pointedRow, notice, ...rest] = mailTo(NEW_HOME).toSorted(
    (a, b) => a.sequence - b.sequence
  )
  expect(rest).toEqual([])
  expect([readRow?.id, readRow?.read]).toEqual([read, 1])
  expect([pointedRow?.id, pointedRow?.read]).toEqual([pointed, 0])
  expect(notice?.body).toContain('handoff msg_read from Asker "Subject of msg_read"')
  expect(notice?.body).not.toContain(pointed)
  // The notice only names it, so it must say how to read what was asked.
  expect(notice?.body).toContain(
    `orca orchestration inbox --terminal ${formatOrcaSessionAddress(NEW_HOME)} --full`
  )
  expect(db.getMessageById(answered)?.to_handle).toBe(formatOrcaSessionAddress(OLD_HOME))
  expect(db.getMessageById(otherChat)?.to_handle).not.toBe(formatOrcaSessionAddress(NEW_HOME))
  // The answer still ends it for its sender, from the Chat that has it now.
  expect(db.recordBotAnswer(read)).toEqual({ posted: false })
})

it('hands the new Home Chat a request still waiting as a card in the old one, once', async () => {
  const waiting = request('msg_waiting', OLD_HOME, 'handoff')
  await settled(OLD_HOME)
  expect(sends.map(({ sessionId }) => sessionId)).toEqual([OLD_HOME])

  await replaceHome(NEW_HOME)
  await settled(NEW_HOME)

  expect(cards.get(sends[0]!.operationId)).toEqual({ kind: 'withdrawn' })
  expect(sends.map(({ sessionId }) => sessionId)).toEqual([OLD_HOME, NEW_HOME])
  expect(db.getStructuredMailSendsForMessages([waiting]).map((row) => row.session_id)).toEqual([
    NEW_HOME
  ])
  expect(db.getBotRequestOutcome(waiting)).toBeNull()
  expect(askerTold()).toEqual([])
})

it('hands the new Home Chat a request whose card was cancelled in the old one', async () => {
  const cancelled = request('msg_cancelled', OLD_HOME, 'handoff')
  await settled(OLD_HOME)
  cards.set(sends[0]!.operationId, { kind: 'rejected', cancelled: true, recovered: false })

  await replaceHome(NEW_HOME)
  await settled(NEW_HOME)

  expect(sends.map(({ sessionId }) => sessionId)).toEqual([OLD_HOME, NEW_HOME])
  expect(db.getBotRequestOutcome(cancelled)).toBeNull()
})

it('lists a request the old Home Chat took whole just before it was replaced', async () => {
  const [handoff, asked] = [
    request('msg_taken', OLD_HOME, 'handoff'),
    request('msg_asked', OLD_HOME, 'question')
  ]
  await settled(OLD_HOME)
  sends.forEach(({ operationId }) => cards.set(operationId, { kind: 'accepted' }))
  expect([handoff, asked].map((id) => db.getMessageById(id)?.read)).toEqual([0, 0])

  await replaceHome(NEW_HOME)

  const notice = mailTo(NEW_HOME).find(({ id }) => id !== handoff && id !== asked)
  expect(JSON.parse(notice?.payload ?? '{}').incomingRequestIds).toEqual([handoff, asked])
  expect([handoff, asked].map((id) => db.getBotRequestOutcome(id))).toEqual([null, null])
  expect(
    db.db.prepare('SELECT taken_by, awaiting FROM bot_requests WHERE message_id = ?').get(asked)
  ).toEqual({ taken_by: `session:${NEW_HOME}`, awaiting: 1 })
  expect(askerTold()).toEqual([])
})

it('tells the sender of a request whose card in the old Home Chat cannot be settled', async () => {
  const held = request('msg_held', OLD_HOME, 'handoff')
  await settled(OLD_HOME)
  cards.set(sends[0]!.operationId, { kind: 'unreadable' })

  await replaceHome(NEW_HOME)

  expect(askerTold()).toEqual([expect.stringContaining('before it read your handoff')])
  expect(db.getBotRequestOutcome(held)).toBe('dropped')
  expect(sends.map(({ sessionId }) => sessionId)).toEqual([OLD_HOME])
})

it('tells the sender of a read request when the new Home Chat could not be told of it', async () => {
  const read = request('msg_read', OLD_HOME, 'handoff')
  db.markAsReadAndDelivered([read], { kind: 'session', sessionId: OLD_HOME })
  vi.spyOn(db, 'insertMessage').mockImplementationOnce(() => {
    throw new Error('disk full')
  })

  await replaceHome(NEW_HOME)

  expect(askerTold()).toEqual([expect.stringContaining('before it answered your handoff')])
  expect(db.getBotRequestOutcome(read)).toBe('dropped')
})

it('moves a question a running worker answers for, and its asker is still owed an answer', async () => {
  const asked = request('msg_asked', OLD_HOME, 'question')
  db.markAsReadAndDelivered([asked], { kind: 'session', sessionId: OLD_HOME })
  await replaceHome(NEW_HOME)
  expect(
    db.db.prepare('SELECT taken_by, awaiting FROM bot_requests WHERE message_id = ?').get(asked)
  ).toEqual({ taken_by: `session:${NEW_HOME}`, awaiting: 1 })
})
