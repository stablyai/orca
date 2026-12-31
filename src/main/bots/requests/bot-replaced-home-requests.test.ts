import { watchBotHandoffLimits } from '../../runtime/agent-session/bots/bot-handoff-limits'
import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE } from '#shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  formatOrcaSessionAddress,
  type OrcaSessionId
} from '../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address-test-fixture'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { Bot } from '../../../shared/bot-types'
import type { StructuredSendAnswer } from '../../native-chat/agent-session-journal/submissions/journal-mail-observation'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { StructuredSessionMail } from '../../runtime/orchestration/mailbox/routing/structured-session-mail'
import { OrchestrationStructuredMailboxPointerDelivery } from '../../runtime/orchestration/mailbox/structured-pointer/structured-mailbox-pointer-delivery'
import {
  dropUnreadBotRequests,
  settleBotRequestFailure
} from '../../runtime/rpc/methods/orchestration/messaging/bot-request-outcome'
import { handOverReplacedBotChatRuns } from '../chats/bot-chat-replacement'

const OLD_HOME = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c1301')
const NEW_HOME = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c1302')

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handover reads only these fields.
const bot = {
  id: 'helper',
  name: 'Helper',
  folderWorkspaceId: 'home',
  chatSessionId: OLD_HOME
} as unknown as Bot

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
    db.runs.createRun({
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
    parts: {
      commands: { automations: { list: () => [] } },
      bots: { records: { list: () => [bot] } },
      records: { getLiveTerminalPaneKey: () => null },
      orchestration: {
        getExistingOrchestrationDb: () => db,
        getOrchestrationDb: () => db
      },
      chatHost: { ensureStructuredAgentSessionHost: async () => {} },
      mail: {
        notifyMessageArrived: (to: string) => void delivery.deliverForHandle(to),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: settling moved mail reads only the delivery.
        structuredSessionMail: new StructuredSessionMail({
          getPointerDelivery: () => delivery
        } as never),
        orchestrationSenderNames: {
          sender: () => ({ name: 'Helper', party: { orcaSessionId: null } })
        }
      }
    }
  } as unknown as OrcaRuntimeService
})

// Deliveries a test started read `db`, `home` and `cards`, so they end before the next test's.
afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await Promise.all([OLD_HOME, NEW_HOME].map((id) => settled(id)))
  db.close()
})

const settled = (sessionId: OrcaSessionId) =>
  delivery.deliverRestoredForHandle(formatOrcaSessionAddress(sessionId))

function request(id: string, to: OrcaSessionId, purpose: 'handoff' | 'question'): string {
  db.botRequests.admitBotRequest({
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
  db.inbox.getAllMessagesForHandle(formatOrcaSessionAddress(sessionId))

const askerTold = () => db.inbox.getAllMessagesForHandle(asker).map(({ body }) => body)

it('moves a replaced Home Chat its open requests once, telling no sender', async () => {
  const read = request('msg_read', OLD_HOME, 'handoff')
  db.inbox.markAsReadAndDelivered([read], { kind: 'session', sessionId: OLD_HOME })
  const pointed = request('msg_pointed', OLD_HOME, 'question')
  db.inbox.markAsDelivered([pointed], formatOrcaSessionAddress(OLD_HOME))
  const answered = request('msg_answered', OLD_HOME, 'handoff')
  db.botRequestOutcomes.recordBotAnswer(answered)
  const otherChat = request(
    'msg_side',
    testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c1303'),
    'handoff'
  )

  await replaceHome(NEW_HOME)

  expect(askerTold()).toEqual([])
  expect([read, pointed].map((id) => db.botRequestOutcomes.getBotRequestOutcome(id))).toEqual([
    null,
    null
  ])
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
  expect(db.inbox.getMessageById(answered)?.to_handle).toBe(formatOrcaSessionAddress(OLD_HOME))
  expect(db.inbox.getMessageById(otherChat)?.to_handle).not.toBe(formatOrcaSessionAddress(NEW_HOME))
  // The answer still ends it for its sender, from the Chat that has it now.
  expect(db.botRequestOutcomes.recordBotAnswer(read)).toEqual({ posted: false })
})

it('keeps a read handoff open when waking the new Home fails after the notice was posted', async () => {
  const id = request('msg_read', OLD_HOME, 'handoff')
  db.inbox.markAsReadAndDelivered([id], { kind: 'session', sessionId: OLD_HOME })
  vi.spyOn(runtime.parts.mail, 'notifyMessageArrived').mockImplementationOnce(() => {
    throw new Error('wake failed')
  })

  await replaceHome(NEW_HOME)

  expect(db.botRequestOutcomes.getBotRequestOutcome(id)).toBeNull()
  expect(db.inbox.getMessageById(id)?.to_handle).toBe(formatOrcaSessionAddress(NEW_HOME))
  expect(askerTold()).toEqual([])
})

it.each(['readable', 'unreadable once'])(
  'hands off a waiting card once when the old journal is %s',
  async (journal) => {
    const waiting = request('msg_waiting', OLD_HOME, 'handoff')
    await settled(OLD_HOME)
    expect(sends.map(({ sessionId }) => sessionId)).toEqual([OLD_HOME])
    if (journal === 'unreadable once') {
      vi.spyOn(cards, 'get').mockReturnValueOnce({ kind: 'unreadable' })
    }

    await replaceHome(NEW_HOME)
    await settled(NEW_HOME)

    expect(cards.get(sends[0]!.operationId)).toEqual({ kind: 'withdrawn' })
    expect(sends.map(({ sessionId }) => sessionId)).toEqual([OLD_HOME, NEW_HOME])
    expect(
      db.structuredMailSends
        .getStructuredMailSendsForMessages([waiting])
        .map((row) => row.session_id)
    ).toEqual([NEW_HOME])
    expect(db.botRequestOutcomes.getBotRequestOutcome(waiting)).toBeNull()
    expect(askerTold()).toEqual([])
  }
)

it('tells the sender of a request whose card in the old Home Chat cannot be settled', async () => {
  const held = request('msg_held', OLD_HOME, 'handoff')
  await settled(OLD_HOME)
  cards.set(sends[0]!.operationId, { kind: 'unreadable' })

  await replaceHome(NEW_HOME)

  expect(askerTold()).toEqual([expect.stringContaining('before it read your handoff')])
  expect(db.botRequestOutcomes.getBotRequestOutcome(held)).toBe('dropped')
  expect(sends.map(({ sessionId }) => sessionId)).toEqual([OLD_HOME])
})

type Notice = 'held' | 'moved' | 'superseded' | number | undefined
function limitedHandoff(ids: string[]) {
  const messages = ids.map((id) => ({ messageId: request(id, OLD_HOME, 'handoff') }))
  db.inbox.markAsReadAndDelivered(ids, { kind: 'session', sessionId: OLD_HOME })
  const opener = {
    itemId: 'mail',
    body: { kind: 'message', from: { orchestration: { message: 'mail-notice', messages } } }
  }
  let notice: Notice = 'held'
  const waiting = Promise.withResolvers<void>()
  const next = {
    itemId: 'next',
    body: {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE }]
    }
  }
  let changed: ((sessionId?: string) => void) | undefined
  const failure = {
    sessionId: OLD_HOME,
    kind: 'turn' as const,
    agent: 'codex',
    id: 'a',
    outcome: 'failure' as const,
    read: async () => ({
      sessionId: OLD_HOME,
      cursor: { epoch: 'e', sequence: 2 },
      submissions: [],
      items: [
        {
          itemId: 'a',
          revision: 1,
          sequence: 1,
          observedAt: 1,
          body: {
            kind: 'turn' as const,
            turnId: 'a',
            state: 'completed' as const,
            outcome: 'failure' as const
          }
        },
        {
          itemId: 'error',
          revision: 1,
          sequence: 2,
          observedAt: 1,
          turnScope: { kind: 'turn' as const, turnItemId: 'a' },
          body: {
            kind: 'status' as const,
            ...agentSessionFailureWords(
              agentSessionFailureFact('usageLimitReached', { usageLimit: {} }),
              { surface: 'row' }
            )
          }
        }
      ]
    })
  }
  const reads = {
    turnAttribution: async (id: string) =>
      id === 'a' ? { opener, messages: [opener] } : { opener: next, messages: [next] },
    acceptedSendOfRow: async () => ({ continuesTurnItemId: 'a' }),
    requestFailure: failure.read,
    usageLimitSweepCut: async () => ({ turnItemId: 'a', chain: 0 })
  }
  const host = {
    deps: {
      store: {
        listRecords: () => [],
        getRecord: () => undefined,
        listConversations: () => [],
        getConversation: () => ({
          provider: 'codex',
          location: { workspaceId: folderWorkspaceKey('home') }
        })
      }
    },
    usageLimitContinue: {
      onDispositionChange: (listener: () => void) => {
        changed = listener
        return () => {
          changed = undefined
        }
      },
      noticeAt: async () => notice,
      disposition: async () => {
        waiting.resolve()
        return notice === undefined ? 'ended' : 'pending'
      }
    },
    journalReads: async () => reads,
    readUsageLimitContinue: async () => undefined
  }

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test supplies only the host reads used by the mailbox.
  setStructuredAgentSessionHost(host as never)
  return {
    waiting: waiting.promise,
    fail: async (value: Notice, id = 'a') => {
      notice = value
      await settleBotRequestFailure(runtime, { ...failure, id })
    },
    end: (restart: boolean) => {
      notice = undefined
      if (restart) {
        setStructuredAgentSessionHost(null)
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: restore the same mailbox host.
        setStructuredAgentSessionHost(host as never)
      } else {
        changed?.(OLD_HOME)
      }
    }
  }
}
it('keeps two handoffs open through a hold and a move without telling either sender to take over', async () => {
  const ids = ['msg_a', 'msg_b']
  const { fail } = limitedHandoff(ids)
  await fail('held')
  await fail('moved')
  expect(askerTold()).toEqual([])
  expect(ids.map((id) => db.botRequestOutcomes.getBotRequestOutcome(id))).toEqual([null, null])
  db.botRequestOutcomes.recordBotAnswer(ids[0]!)
  await fail(undefined, 'b')
  expect(ids.map((id) => db.botRequestOutcomes.getBotRequestOutcome(id))).toEqual([
    'answered',
    'unanswered'
  ])
  expect(askerTold()).toHaveLength(1)
})

it('drops a superseded limit before it closes the handoff', async () => {
  const { fail } = limitedHandoff(['msg_old'])
  await fail('superseded')
  expect(askerTold()).toEqual([])
  expect(db.botRequestOutcomes.getBotRequestOutcome('msg_old')).toBeNull()
})

it('keeps a timed reset notice separate from the final result on repeated observations', async () => {
  const id = 'msg_reset'
  const { fail } = limitedHandoff([id])
  await fail(1800000000000)
  await fail(1800000000000)
  expect(askerTold()).toHaveLength(1)
  expect(db.botRequestOutcomes.getBotRequestOutcome(id)).toBeNull()
  await fail(undefined)
  expect(db.botRequestOutcomes.getBotRequestOutcome(id)).toBe('unanswered')
  expect(askerTold()).toHaveLength(2)
})

it.each([false, true])(
  'settles a cancelled hold once, including after a restart (%s)',
  async (restart) => {
    const { fail, end, waiting } = limitedHandoff(['msg_cancel'])
    await fail('held')
    expect(askerTold()).toEqual([])
    const mailed = Promise.withResolvers<void>()
    const stop = watchBotHandoffLimits(runtime, db)
    try {
      vi.spyOn(runtime.parts.mail, 'notifyMessageArrived').mockImplementation(() =>
        mailed.resolve()
      )
      await waiting
      end(restart)
      await mailed.promise
      expect(askerTold()).toHaveLength(1)
      expect(db.botRequestOutcomes.getBotRequestOutcome('msg_cancel')).toBe('unanswered')
    } finally {
      stop()
    }
  }
)
