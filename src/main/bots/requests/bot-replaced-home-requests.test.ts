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
import { orchestrationReader } from '../../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import { readWorkerHandoffs } from '../../runtime/orchestration/db/bot-requests/worker-handoff-reports'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { openRemoteRunLink } from '../../runtime/orchestration/db/remote-owned/remote-run-links'
import {
  reserveRemotePlacement,
  recordRemoteStart
} from '../../runtime/orchestration/db/remote-owned/remote-placements'
import { recordRemoteDispatchState } from '../../runtime/orchestration/db/remote-owned/remote-dispatch-records'
import { StructuredSessionMail } from '../../runtime/orchestration/mailbox/routing/structured-session-mail'
import { OrchestrationStructuredMailboxPointerDelivery } from '../../runtime/orchestration/mailbox/structured-pointer/structured-mailbox-pointer-delivery'
import {
  dropUnreadBotRequests,
  recheckBotHandoffs,
  settleBotRequestTurn,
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
  // The reader thread cannot reopen an in-memory database. Run its real query here.
  vi.spyOn(orchestrationReader(), 'read').mockImplementation(async (connection, read, args) => {
    if (read !== 'workerHandoffs' || !('reports' in args) || !('botId' in args)) {
      throw new Error(`Unexpected read: ${read}`)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the query returns the workerHandoffs response.
    return readWorkerHandoffs(connection, args) as never
  })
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
  vi.restoreAllMocks()
  db.close()
})

const settled = (sessionId: OrcaSessionId) =>
  delivery.deliverRestoredForHandle(formatOrcaSessionAddress(sessionId))

function request(
  id: string,
  to: OrcaSessionId,
  purpose: 'handoff' | 'question',
  runId?: string
): string {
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
      to: runId ? `run:${runId}` : formatOrcaSessionAddress(to),
      runId,
      subject: `Subject of ${id}`,
      type: purpose
    }
  })
  return id
}

const patchRecord = (id: string, patch: object) =>
  db.db
    .prepare('UPDATE bot_requests SET record=json_patch(record,?) WHERE message_id=?')
    .run(JSON.stringify(patch), id)

async function replaceHome(next: OrcaSessionId): Promise<void> {
  const replaced = home
  home = next
  await handOverReplacedBotChatRuns(runtime, bot, replaced, next)
  await dropUnreadBotRequests(runtime, bot.id, 'new-chat', replaced)
}

const mailTo = (sessionId: OrcaSessionId) =>
  db.inbox.getAllMessagesForHandle(formatOrcaSessionAddress(sessionId))

const outcomesOf = (ids: string[]) =>
  ids.map((id) => db.botRequestOutcomes.getBotRequestOutcome(id))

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
  expect(outcomesOf([read, pointed])).toEqual([null, null])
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
function handoffRun(coordinatorOrcaSessionId: OrcaSessionId) {
  return db.runs.createRun({
    objective: 'owned',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId
  }).id
}

function limitedHandoff(ids: string[], target?: string) {
  const runId = target === 'run' ? handoffRun(OLD_HOME) : undefined
  ids.forEach((id) => request(id, OLD_HOME, 'handoff', runId))
  db.inbox.markAsReadAndDelivered(ids, { kind: 'session', sessionId: OLD_HOME })
  if (target?.startsWith('room')) {
    ids.forEach((id) => patchRecord(id, { group: { id: 'room', name: 'Room' } }))
  }
  const mail = (itemId: string, mailIds: string[]) => {
    const messages = mailIds.map((messageId) => ({ messageId }))
    const from = { orchestration: { message: 'mail-notice', messages } }
    return { itemId, body: { kind: 'message', from } }
  }
  let notice: Notice = 'held'
  let [ended, refused, moving, due] = [false, false, target === 'crash', target === 'fallback due']
  const next = {
    itemId: 'next',
    body: {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE }]
    }
  }
  let changed: ((sessionId?: string) => void) | undefined
  const row = { revision: 1, observedAt: 1 }
  const limit = agentSessionFailureFact('usageLimitReached', { usageLimit: {} })
  const fact = moving ? agentSessionFailureFact('providerExited') : limit
  const failure = (id = 'a') => ({
    sessionId: OLD_HOME,
    kind: 'turn' as const,
    agent: 'codex',
    id,
    outcome: 'failure' as const,
    read: async () => ({
      sessionId: OLD_HOME,
      cursor: { epoch: 'e', sequence: 2 },
      submissions: [],
      items: [
        {
          ...row,
          itemId: id,
          sequence: 1,
          body: { kind: 'turn', turnId: id, state: 'completed', outcome: 'failure' } as const
        },
        {
          ...row,
          itemId: target === 'exit row' && id === 'c' ? 'orca:provider-exit%3Achat' : 'error',
          sequence: 2,
          turnScope: { kind: 'turn' as const, turnItemId: id },
          body: {
            kind: 'status' as const,
            ...agentSessionFailureWords(fact, { surface: 'row' })
          }
        }
      ]
    })
  })
  let latestTurn = { turnId: 'person', state: 'completed' }
  let waitingAnswer: unknown
  const mailTurns = new Map([['a', mail('mail', ids)]])
  let third: { state: string; outcome?: string } | undefined
  const reads = {
    operationWindow: async () => ({ snapshot: { items: [] }, complete: true }),
    input: async () => ({
      results: [
        { kind: 'newest-turn', turn: latestTurn },
        { kind: 'pending-submissions', submissions: [] },
        { kind: 'waiting-person', answer: waitingAnswer }
      ]
    }),
    turnAttribution: async (id: string) => {
      const own = { b: next, c: { ...next, itemId: 'third' } }[id]
      const messages = [own, mailTurns.get(id)].filter((message) => message !== undefined)
      return { opener: messages[0], messages }
    },
    // Each later Continue names the first limited turn.
    acceptedSendOfRow: async (itemId: string) =>
      itemId === 'mail' ? null : { continuesTurnItemId: 'a', clientMessageId: itemId },
    requestFailure: async (_kind: string, id: string) => failure(id).read(),
    automationRun: async (clientMessageId: string) => {
      const turnId = clientMessageId === 'third' ? 'c' : 'b'
      const ended =
        target === 'quit' ? { state: 'interrupted' } : { state: 'completed', outcome: 'failure' }
      const turn = turnId === 'c' ? third : ended
      return {
        submissions: [{ clientMessageId, dispatchState: 'accepted', providerItemId: null }],
        items: [
          {
            itemId: turnId,
            body: { kind: 'turn', turnId, userItemId: `orca:${clientMessageId}`, ...turn }
          }
        ]
      }
    },
    turnContinuation: async (turns: string[]) =>
      turns.includes('a') &&
      (third || target === 'linked failure after restart' || target === 'quit')
        ? { clientMessageId: third ? 'third' : 'next', dispatchState: 'accepted' }
        : refused
          ? { clientMessageId: 'next', dispatchState: 'rejected' }
          : null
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
      fallback: { isMovingUnresponsive: () => moving, moveOf: async () => due && { kind: 'due' } },
      noticeAt: async () => {
        if (target?.startsWith('read error')) {
          throw new Error('unreadable')
        }
        return notice
      },
      disposition: async () => (ended || moving || notice === undefined ? 'ended' : 'pending')
    },
    conversation: async () => ({
      journal: { readInOrder: (read: (input: typeof reads) => Promise<void>) => read(reads) }
    }),
    journalReads: async (chat: string) => {
      if (chat === NEW_HOME) {
        throw new Error('unreadable chat')
      }
      return reads
    },
    readUsageLimitContinue: async () =>
      target === 'overtaken' ? { state: 'scheduled', turnItemId: 'newer' } : undefined
  }

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test supplies only the host reads used by the mailbox.
  setStructuredAgentSessionHost(host as never)
  return {
    finish: async (turnId: string, newest = turnId, awaitingUser?: true) => {
      latestTurn = { turnId: newest, state: newest === turnId ? 'completed' : 'running' }
      await settleBotRequestTurn(runtime, OLD_HOME, turnId, { outcome: 'success', awaitingUser })
    },
    withMailTurn: (turnId: string, mailIds: string[]) => {
      mailTurns.set(turnId, mail(`u-${turnId}`, mailIds))
    },
    thirdAccount: (state: string, outcome?: string) => {
      ended = true
      third = { state, outcome }
    },
    setWaitingPerson: (value: unknown) => {
      waitingAnswer = value
    },
    overtaken: async (unreadable: boolean) => {
      const turn = { superseded: AbortSignal.abort(), runIfCurrent: async () => {} }
      await settleBotRequestFailure(runtime, {
        ...failure(),
        turn,
        read: async () => {
          const found = await failure().read()
          return unreadable ? null : { ...found, items: found.items.slice(0, 1) }
        }
      })
    },
    fail: async (value: Notice, id = 'a') => {
      notice = value
      const move = moving ? Promise.resolve('waiting' as const) : undefined
      await settleBotRequestFailure(runtime, failure(id), move)
    },
    end: async (story: string) => {
      ;[ended, moving, due] = [true, false, false]
      refused = story === 'refused'
      notice = refused ? 'moved' : undefined
      if (story.includes('person')) {
        await settleBotRequestTurn(runtime, OLD_HOME, 'person')
      } else if (story.endsWith('restart')) {
        setStructuredAgentSessionHost(null)
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: restore the same mailbox host.
        setStructuredAgentSessionHost(host as never)
      } else {
        changed?.(OLD_HOME)
      }
    }
  }
}

const expectAnsweredEnded = () =>
  expect(db.botRequestOutcomes.getBotRequestOutcomeEnd('msg_answered')?.endedAt).toBeTruthy()

it.each(['a', 'idle'])('settles superseded handoffs only at an idle end: %s', async (end) => {
  const { finish, setWaitingPerson } = limitedHandoff([
    'msg_first',
    'msg_answered',
    'msg_passed_on'
  ])
  request('msg_parent', NEW_HOME, 'handoff')
  // Asked from another conversation, so it has no card that would keep an end silent.
  patchRecord('msg_passed_on', { answersRequest: 'msg_parent', askedInConversation: 'other' })
  db.botRequestOutcomes.recordBotAnswer('msg_answered')
  await finish('person', 'newer')
  expect(db.botRequestOutcomes.getBotRequestOutcome('msg_first')).toBeNull()
  expect(db.botRequestOutcomes.getBotRequestOutcomeEnd('msg_answered')?.endedAt).toBeNull()
  expect(askerTold()).toEqual([])

  await finish('newer')
  expect(db.botRequestOutcomes.getBotRequestOutcome('msg_first')).toBe('unanswered')
  expectAnsweredEnded()
  // A passed-on handoff waits only while the request it answers is open.
  expect(db.botRequestOutcomes.getBotRequestOutcome('msg_passed_on')).toBeNull()
  db.botRequestOutcomes.recordBotAnswer('msg_parent')
  setWaitingPerson({})
  await finish(end, end, end === 'a' || undefined)
  expect(db.botRequestOutcomes.getBotRequestOutcome('msg_passed_on')).toBeNull()
  setWaitingPerson(undefined)
  await finish(end)
  expect(db.botRequestOutcomes.getBotRequestOutcome('msg_passed_on')).toBe('unanswered')
  // These settle passively, without waking the sender.
  expect(askerTold()).toEqual([])
})

it('recovers superseded handoffs only for Runs the chat still coordinates', async () => {
  const { finish } = limitedHandoff(['msg_open', 'msg_answered'], 'run')
  db.botRequestOutcomes.recordBotAnswer('msg_answered')
  const staleRun = handoffRun(OLD_HOME)
  const stale = request('msg_stale', OLD_HOME, 'handoff', staleRun)
  const other = request('msg_other', NEW_HOME, 'handoff', handoffRun(NEW_HOME))
  db.inbox.markAsReadAndDelivered([stale], { kind: 'session', sessionId: OLD_HOME })
  db.inbox.markAsReadAndDelivered([other], { kind: 'session', sessionId: NEW_HOME })
  db.db
    .prepare('UPDATE runs SET consumer_generation = consumer_generation + 1 WHERE id = ?')
    .run(staleRun)

  await finish('person')
  expect(db.botRequestOutcomes.getBotRequestOutcome('msg_open')).toBe('unanswered')
  expectAnsweredEnded()
  expect(db.botRequestOutcomes.getBotRequestOutcome(stale)).toBeNull()
  expect(db.botRequestOutcomes.getBotRequestOutcome(other)).toBeNull()
  expect(askerTold()).toEqual([])
})

it.each(['creator', 'coordinator'])(
  'defers superseded handoffs through a remote start and dispatch for the %s',
  async (role) => {
    const { finish } = limitedHandoff(['msg_open', 'msg_answered'])
    db.botRequestOutcomes.recordBotAnswer('msg_answered')
    const run = handoffRun(role === 'coordinator' ? OLD_HOME : NEW_HOME)
    const link = openRemoteRunLink(db, run, {
      environmentId: 'env_server',
      name: 'Server',
      peerFingerprint: 'fp_server',
      homePeerFingerprint: 'fp_home',
      pairingRevision: 1
    })
    const taskId = 'task_0123456789ab'
    const requestKey = 'start'
    const dispatchId = 'ctx_0123456789ab'
    reserveRemotePlacement(db, {
      link,
      taskId,
      requestKey,
      create: { spec: 'work' },
      creator: { kind: 'session', orcaSessionId: role === 'creator' ? OLD_HOME : NEW_HOME }
    })
    const stillOpen = async (turn: string) => {
      await finish(turn)
      expect(db.botRequestOutcomes.getBotRequestOutcome('msg_open')).toBeNull()
      expect(db.botRequestOutcomes.getBotRequestOutcomeEnd('msg_answered')?.endedAt).toBeNull()
    }
    await stillOpen('reserved')
    recordRemoteStart(db, { conversationId: link.conversation_id, taskId, requestKey, dispatchId })
    await stillOpen('dispatched')
    recordRemoteDispatchState(db, dispatchId, {
      status: 'completed',
      worker_state: 'succeeded',
      last_failure: null,
      agent: null
    })
    await finish('idle')
    expect(db.botRequestOutcomes.getBotRequestOutcome('msg_open')).toBe('unanswered')
    expectAnsweredEnded()
  }
)

it('ends an answered superseded handoff even when no sender needs a notice', async () => {
  const { finish } = limitedHandoff(['msg_answered'])
  db.botRequestOutcomes.recordBotAnswer('msg_answered')
  await finish('person')
  expect(db.botRequestOutcomes.getBotRequestOutcomeEnd('msg_answered')).toEqual({
    outcome: 'answered',
    endedAt: expect.any(String)
  })
  expect(askerTold()).toEqual([])
})

it('closes a long-forgotten handoff without asking its sender to redo it', async () => {
  const { finish } = limitedHandoff(['msg_old', 'msg_peer', 'msg_recent'])
  db.peerMail.linkPeerMailMessage({
    conversationId: 'paired',
    peerFingerprint: 'peer',
    messageId: 'msg_peer',
    senderLabel: 'Asker on a paired computer'
  })
  // A worker's handoff has no card, so its sender hears an end by mail.
  db.db.prepare("UPDATE bot_requests SET record=json_set(record,'$.fromWorker',json('true'))").run()
  db.db
    .prepare("UPDATE messages SET created_at=datetime('now','-2 days') WHERE id <> 'msg_recent'")
    .run()
  await finish('person')
  // Ended here only, the paired sender's own copy would stay open for good.
  expect(outcomesOf(['msg_old', 'msg_recent'])).toEqual(['unanswered', 'unanswered'])
  expect(outcomesOf(['msg_peer'])).toEqual([null])
  expect(db.inbox.getAllMessagesForHandle(asker).map(({ reply_to }) => reply_to)).toEqual([
    'msg_recent'
  ])
})

it('keeps a superseded handoff on hold while its account switch is pending', async () => {
  const { fail, finish } = limitedHandoff(['msg_switch'])
  await fail('held')
  const ordinary = request('msg_ordinary', OLD_HOME, 'handoff')
  db.inbox.markAsReadAndDelivered([ordinary], { kind: 'session', sessionId: OLD_HOME })
  await finish('person')
  expect(db.botRequestOutcomes.getBotRequestOutcome('msg_switch')).toBeNull()
  expect(db.botRequestOutcomes.getBotRequestOutcome(ordinary)).toBe('unanswered')
  expect(askerTold()).toEqual([])
})

it('settles deferred handoffs on an idle worker-report turn once remote work, waiting person and mid-read mail clear', async () => {
  const { finish, end, withMailTurn, setWaitingPerson } = limitedHandoff([
    'msg_open',
    'msg_answered'
  ])
  patchRecord('msg_open', { fromWorker: true })
  db.botRequestOutcomes.recordBotAnswer('msg_answered')
  const runId = handoffRun(OLD_HOME)
  const report = db.messages.insertMessage({
    type: 'worker_done',
    from: 'dispatch:ctx_unlinked',
    to: `run:${runId}`,
    runId,
    subject: 'Done'
  })
  const shown = db.messages.insertMessage({
    type: 'status',
    from: asker,
    to: formatOrcaSessionAddress(OLD_HOME),
    subject: 'Shown'
  })
  // Unretired own report (read = 0) and delivered-but-unread status must not strand idle recovery.
  db.db
    .prepare("UPDATE messages SET delivered_at = datetime('now') WHERE id IN (?, ?)")
    .run(report.id, shown.id)
  db.structuredMailSends.reserveStructuredMailSend({
    mailbox_handle: report.to_handle,
    message_id: report.id,
    session_id: OLD_HOME,
    operation_id: 'report-card',
    minted_at_ms: 1
  })
  withMailTurn('report', [report.id])
  const stillOpen = async () => {
    await finish('report')
    expect(db.botRequestOutcomes.getBotRequestOutcome('msg_open')).toBeNull()
    expect(db.botRequestOutcomes.getBotRequestOutcomeEnd('msg_answered')?.endedAt).toBeNull()
  }
  const link = openRemoteRunLink(db, runId, {
    environmentId: 'env_s',
    name: 'S',
    peerFingerprint: 'fp_s',
    homePeerFingerprint: 'fp_h',
    pairingRevision: 1
  })
  reserveRemotePlacement(db, {
    link,
    taskId: 'task_r1',
    requestKey: 'r1',
    create: { spec: 'w' },
    creator: { kind: 'session', orcaSessionId: OLD_HOME }
  })
  await stillOpen()
  recordRemoteStart(db, {
    conversationId: link.conversation_id,
    taskId: 'task_r1',
    requestKey: 'r1',
    dispatchId: 'ctx_r1'
  })
  recordRemoteDispatchState(db, 'ctx_r1', {
    status: 'completed',
    worker_state: 'succeeded',
    last_failure: null,
    agent: null
  })
  setWaitingPerson({ itemId: 'q1' })
  await stillOpen()
  setWaitingPerson(undefined)
  const raced: string[] = []
  vi.spyOn(orchestrationReader(), 'read').mockImplementationOnce(async (connection, read, args) => {
    if (read !== 'workerHandoffs' || !('reports' in args) || !('botId' in args)) {
      throw new Error(`Unexpected read: ${read}`)
    }
    const result = readWorkerHandoffs(connection, args)
    raced.push(
      db.messages.insertMessage({
        type: 'status',
        from: asker,
        to: formatOrcaSessionAddress(OLD_HOME),
        subject: 'Mid'
      }).id
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the query returns the workerHandoffs response.
    return result as never
  })
  await stillOpen()
  db.inbox.markAsReadAndDelivered(raced, { kind: 'session', sessionId: OLD_HOME })
  await finish('report')
  const notices = () => db.inbox.getAllMessagesForHandle(asker).map(({ reply_to }) => reply_to)
  expect(db.botRequestOutcomes.getBotRequestOutcome('msg_open')).toBe('unanswered')
  expectAnsweredEnded()
  expect(notices()).toEqual(['msg_open'])
  // A restart and repeated settlement of the same turn never sends a second notice.
  await end('restart')
  await finish('report')
  expect(notices()).toEqual(['msg_open'])
})

it.each([
  ['b', 'completed', 'failure'],
  ['c', 'completed', 'failure'],
  ['c', 'interrupted', undefined],
  ['c', 'interrupted', undefined, 'exit row'],
  ['c', 'completed', 'success']
])('keeps two handoffs until turn %s is %s: %s', async (last, state, outcome, row?: string) => {
  const ids = ['msg_a', 'msg_b']
  const { fail, finish, withMailTurn, thirdAccount } = limitedHandoff(['msg_a'], row)
  await fail('held')
  await fail('moved')
  request('msg_b', OLD_HOME, 'handoff')
  db.inbox.markAsReadAndDelivered(['msg_b'], { kind: 'session', sessionId: OLD_HOME })
  withMailTurn('b', ['msg_b'])
  if (last === 'c') {
    await fail('moved', 'b')
    thirdAccount('running')
    await recheckBotHandoffs(runtime, db)
  }
  expect(askerTold()).toEqual([])
  expect(outcomesOf(ids)).toEqual([null, null])
  db.botRequestOutcomes.recordBotAnswer(ids[0]!)
  if (last === 'c') {
    thirdAccount(state, outcome)
  }
  const end = () => (outcome === 'success' ? finish(last) : fail(undefined, last))
  await (row ? recheckBotHandoffs(runtime, db) : end())
  expect(outcomesOf(ids)).toEqual(['answered', 'unanswered'])
  expect(askerTold()).toHaveLength(outcome === 'success' ? 0 : 1)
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

it.each(['quit', 'restart', 'unreadable first', 'room hold'])(
  'settles only proven ends after %s',
  async (story) => {
    const { fail, end } = limitedHandoff(['msg_a'], story)
    if (story === 'unreadable first') {
      request('msg_0', NEW_HOME, 'handoff')
      patchRecord('msg_0', { limitSession: NEW_HOME, limitTurn: 'z' })
    }
    await fail(story === 'quit' ? 'moved' : 'held')
    if (story !== 'room hold') {
      await end('restart')
      await recheckBotHandoffs(runtime, db)
      if (story === 'quit') {
        expect(askerTold()).toEqual([])
        expect(db.botRequestOutcomes.getBotRequestOutcome('msg_a')).toBeNull()
        await fail(undefined, 'b')
      }
      await recheckBotHandoffs(runtime, db)
    }
    expect(db.botRequestOutcomes.getBotRequestOutcome('msg_a')).toBe('unanswered')
    expect(askerTold()).toHaveLength(1)
    if (story === 'unreadable first') {
      expect(db.botRequestOutcomes.getBotRequestOutcome('msg_0')).toBeNull()
    }
  }
)

it.each([
  'held then person',
  'reset then person',
  'run',
  'refused',
  'crash',
  'linked failure after restart',
  'overtaken',
  'unreadable',
  'room',
  'stop',
  'restart',
  'read error pending',
  'read error',
  'fallback due',
  'exhausted'
])('ends two handoffs once each: %s', async (story) => {
  const ids = ['msg_a', 'msg_b']
  const { fail, end, overtaken } = limitedHandoff(ids, story)
  const stop = watchBotHandoffLimits(runtime, db)
  try {
    if (story === 'overtaken' || story === 'unreadable') {
      await overtaken(story === 'unreadable')
    } else {
      const timed = story === 'reset then person' || story === 'room'
      await fail(
        timed
          ? 1800000000000
          : story === 'refused'
            ? 'moved'
            : story === 'exhausted' || story === 'fallback due' || story === 'read error'
              ? undefined
              : 'held'
      )
      if (story !== 'exhausted' && story !== 'read error' && story !== 'room') {
        expect(askerTold()).toHaveLength(timed ? 2 : 0)
        await end(story)
        await end(story)
      }
    }
    await vi.waitFor(() => expect(outcomesOf(ids)).toEqual(['unanswered', 'unanswered']))
    const replies = db.inbox
      .getAllMessagesForHandle(asker)
      .flatMap((m) => (m.reply_to ? [m.reply_to] : []))
    expect(replies.sort()).toEqual(ids)
    expect(askerTold()).toHaveLength(story === 'reset then person' ? 4 : 2)
  } finally {
    stop()
  }
})
