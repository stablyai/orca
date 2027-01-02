import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { createOrchestrationRpcHarness } from '../../rpc-test-harness'
import { botChat, runningTurnItems } from '../../federation/sending-bot-turn.test-fixture'
import { setStructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import { readWorkerDock } from '../../../../../orchestration/dock/worker-dock-read'
import {
  readRemoteWorkPending,
  readWorkerHandoffs
} from '../../../../../orchestration/db/bot-requests/worker-handoff-reports'
import { orchestrationReader } from '../../../../../orchestration/db/reader-worker/orchestration-reader-client'
import {
  closeRemoteRunLink,
  openRemoteRunLink,
  remoteServerPin
} from '../../../../../orchestration/db/remote-owned/remote-run-links'
import { markRemotePlacementNeverSent } from '../../../../../orchestration/db/remote-owned/remote-placement-hold'
import {
  recordRemoteStart,
  reserveRemotePlacement,
  settleRemoteAttemptHere
} from '../../../../../orchestration/db/remote-owned/remote-placements'
import { importRemoteOwnedItem } from '../../../../../orchestration/db/remote-owned/remote-owned-import'
import { chatHandles } from '../../messaging/bot-status-waiting-ask'
import { settleBotRequestTurn } from '../../messaging/bot-request-outcome'
import { sessionMailTaker } from '../../../../../orchestration/db/messages/mail-taker'
import { workerReportObservation } from '../../../../../orchestration/workers/reports/worker-report-observation'
import { handoffOfWorkerStart } from './worker-handoff-link'

const MAPLE = testOrcaSessionId('00000001')
const CEDAR = testOrcaSessionId('00000002')
const BIRCH = testOrcaSessionId('00000003')
const CEDAR_CLEARED = testOrcaSessionId('00000004')

const issued = { turnId: 'running', turnItemId: 'turn-1' }
const h = createOrchestrationRpcHarness()
let db: OrchestrationDb
let runtime: OrcaRuntimeService
/** Each chat's running turn: the message that opened it, then those it took later. */
let turns: Record<string, AgentJournalRenderItem[]>
let cleared: boolean
let handoffs = 0

const newestTurn = async () => ({ turnId: issued.turnId, state: 'running' })
function runningSource(id: string) {
  const messages = turns[id] ?? []
  return { turnItemId: issued.turnItemId, opener: messages[0] ?? null, messages }
}

const records = () =>
  [MAPLE, CEDAR, BIRCH, CEDAR_CLEARED].map((id) => {
    const chat = id === CEDAR_CLEARED ? CEDAR : id
    const record = { ...botChat(chat, chat).record, sessionId: id }
    return id === CEDAR && cleared
      ? {
          ...record,
          conversationCommand: {
            command: 'clear',
            phase: 'committed',
            replacementSessionId: CEDAR_CLEARED
          }
        }
      : record
  })

const conversations = {
  getConversation: (id: string) => records().find((r) => r.sessionId === id) ?? null,
  listConversations: records
}

beforeEach(() => {
  ;({ db, runtime } = h.setup(false))
  turns = {}
  cleared = false
  const host = {
    deps: { store: conversations },
    journalReads: async (id: string) => ({
      newestTurn,
      turnAttribution: async () => runningSource(id)
    })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the record store and the running turn are read.
  setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
  vi.spyOn(runtime.parts.chatHost, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)
})
afterEach(() => {
  setStructuredAgentSessionHost(null)
  vi.restoreAllMocks()
  h.cleanup()
})

const handoffMail = (from: string, to: string) => ({
  from: `orca_session_id:${from}`,
  to: `orca_session_id:${to}`,
  subject: 'Tidy the seed list',
  type: 'handoff' as const
})

function handOver(from: string, to = CEDAR): string {
  const id = `msg_handoff_${(handoffs += 1)}`
  db.botRequests.admitBotRequest({
    rootKey: id,
    fromBotId: from,
    toBotId: to,
    purpose: 'handoff',
    depth: 0,
    record: '{}',
    message: { ...handoffMail(from, to), id }
  })
  return id
}

/** Has a chat's running turn opened by one card of this mail, or by its owner's own message with none. */
function turn(session: string, ...mail: string[]) {
  turns[session] = [message('u1', mail)]
}

function message(itemId: string, mail: string[]): AgentJournalRenderItem {
  const messages = mail.map((messageId) => ({ messageId }))
  const from = mail.length
    ? { kind: 'agent', orchestration: { message: 'mail-notice', messages } }
    : undefined
  const [opener] = runningTurnItems({
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'go' }],
    from
  })
  return { ...opener!, itemId }
}

/** A start as worker-start makes it: a follow-up or retry never reads the turn. */
async function start(
  options: {
    session?: string
    followUpOf?: string
    retryOf?: string
    item?: { messageId: string; chatId: string }
    named?: boolean
  } = {}
) {
  const { session = CEDAR, followUpOf, retryOf, item, named = item !== undefined } = options
  const { handoffMessageId } =
    followUpOf || retryOf
      ? {}
      : await handoffOfWorkerStart(runtime, db, session, { item, named, issued })
  const earlier = retryOf ? db.dispatches.getDispatchContextById(retryOf) : undefined
  return db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'session', orcaSessionId: CEDAR },
    maxDepth: 5,
    ...(earlier ? { taskId: earlier.task_id } : { taskSpec: 'Tidy' }),
    taskRunId: earlier?.run_id ?? chatRun().id,
    startOptions: {},
    handoffMessageId,
    followUpOf,
    retryOf
  }).dispatch.id
}

const chatRun = (coordinatorOrcaSessionId = CEDAR, objective = 'Garden') =>
  db.runs.createRun({
    objective,
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId
  })

const settle = (dispatch: string, state: 'succeeded' | 'failed') =>
  db.db.prepare('UPDATE worker_dispatches SET state = ? WHERE dispatch_id = ?').run(state, dispatch)

const pill = (chat: string) =>
  readWorkerDock(db, {
    party: `orca_session_id:${chat}`,
    direction: 'around',
    currentOnly: true
  }).elsewhere?.map(({ source, running }) => [source, running]) ?? []

it('counts the two workers started for the handoffs, not the seven of other jobs', async () => {
  turn(CEDAR)
  for (let i = 0; i < 4; i += 1) {
    await start()
  }
  const first = handOver(MAPLE)
  expect(pill(MAPLE)).toEqual([])
  turn(CEDAR, first)
  await start()
  turn(CEDAR, handOver(MAPLE))
  await start()
  turn(CEDAR)
  for (let i = 0; i < 3; i += 1) {
    await start()
  }
  expect(pill(MAPLE)).toEqual([[CEDAR, 2]])
})

it('keeps two open handoffs apart, and counts for neither when one turn took both', async () => {
  const maple = handOver(MAPLE)
  const birch = handOver(BIRCH)
  turn(CEDAR, maple)
  await start()
  turn(CEDAR, birch)
  await start()
  turn(CEDAR, maple, birch)
  await start()
  // An owner's message, or another handoff, that joined the running turn leaves it unclear too.
  turns[CEDAR] = [message('u1', [maple]), message('u2', [])]
  await start()
  turns[CEDAR] = [message('u1', []), message('u2', [birch])]
  await start()
  expect(pill(MAPLE)).toEqual([[CEDAR, 1]])
  expect(pill(BIRCH)).toEqual([[CEDAR, 1]])
})

it('leaves out a worker started for a named item or question the turn’s handoff does not cover', async () => {
  turn(CEDAR, handOver(MAPLE))
  await start({ named: true })
  await start({ item: { messageId: 'msg_item_none', chatId: CEDAR } })
  expect(pill(MAPLE)).toEqual([])
  await start()
  expect(pill(MAPLE)).toEqual([[CEDAR, 1]])
})

it('keeps the issuing turn separate from the handoff and never charges a replacement turn', async () => {
  const mail = handOver(MAPLE)
  turn(CEDAR, mail)
  const links = (named: boolean, receipt = issued) =>
    handoffOfWorkerStart(runtime, db, CEDAR, { named, issued: receipt })
  const creatorTurn = { sessionId: CEDAR, turnItemId: 'turn-1' }
  expect(await links(false)).toEqual({ handoffMessageId: mail, creatorTurn })
  expect(await links(true)).toEqual({ creatorTurn })
  expect(await links(false, { ...issued, turnId: 'older' })).toEqual({})
  expect(await links(false, { ...issued, turnItemId: 'replaced' })).toEqual({})
  turns[CEDAR]!.push(message('u2', []))
  expect(await links(false)).toEqual({})
})

it('never links a copy of a handoff sent to a group', async () => {
  const [copy] = db.messages.insertMessages(
    [CEDAR, BIRCH].map((to) => ({ ...handoffMail(MAPLE, to), delegation: false }))
  )
  turn(CEDAR, copy!.id)
  await start()
  expect(pill(MAPLE)).toEqual([])
})

it('keeps what a retried or continued worker had, whatever handoff the turn took', async () => {
  turn(CEDAR)
  const older = await start()
  turn(CEDAR, handOver(MAPLE))
  const mapleWorker = await start()
  settle(older, 'succeeded')
  settle(mapleWorker, 'failed')
  db.db
    .prepare(
      "UPDATE tasks SET status = 'failed' WHERE id = (SELECT task_id FROM dispatch_contexts WHERE id = ?)"
    )
    .run(mapleWorker)
  turn(CEDAR, handOver(BIRCH))
  await start({ retryOf: mapleWorker })
  await start({ followUpOf: older })
  expect(pill(MAPLE)).toEqual([[CEDAR, 1]])
  expect(pill(BIRCH)).toEqual([])
})

it('counts a worker on an item handed to this chat, through its Run too, until the item moves', async () => {
  const run = chatRun()
  const messageId = db.messages.insertMessage({
    from: `orca_session_id:${MAPLE}`,
    to: `run:${run.id}`,
    subject: 'New item: Tidy the seed list',
    type: 'handoff',
    runId: run.id
  }).id
  turn(CEDAR)
  await start({ item: { messageId, chatId: `run:${run.id}` } })
  await start({ item: { messageId, chatId: BIRCH } })
  expect(pill(MAPLE)).toEqual([[CEDAR, 1]])
})

it('counts once the handoff is worked on by a chat it was moved to, or after its pair was cleaned up', async () => {
  const handoff = handOver(MAPLE)
  db.db.prepare('DELETE FROM worker_dock_delegations').run()
  // Cedar's Home Chat was replaced: the open handoff is sent to the new one under the same id.
  turn(CEDAR, handoff)
  await start()
  expect(pill(MAPLE)).toEqual([[CEDAR, 1]])
})

it('still counts for the handoff after the receiving chat is cleared', async () => {
  const handoff = handOver(MAPLE)
  cleared = true
  turn(CEDAR_CLEARED, handoff)
  await start({ session: CEDAR_CLEARED })
  turn(CEDAR_CLEARED)
  await start({ session: CEDAR_CLEARED })
  expect(pill(MAPLE)).toEqual([[CEDAR, 1]])
})

it('keeps a finished handoff’s own running worker and none started later', async () => {
  const handoff = handOver(MAPLE)
  turn(CEDAR, handoff)
  const worker = await start()
  db.db
    .prepare(
      "INSERT INTO bot_request_outcomes (message_id, outcome, ended_at) VALUES (?, 'answered', datetime('now', '-1 hour'))"
    )
    .run(handoff)
  turn(CEDAR)
  await start()
  expect(pill(MAPLE)).toEqual([[CEDAR, 1]])
  settle(worker, 'succeeded')
  expect(pill(MAPLE)).toEqual([])
})

const acceptReport = (dispatchId: string, outcome: 'succeeded' | 'failed' = 'succeeded') => {
  const dispatch = db.dispatches.getDispatchContextById(dispatchId)!
  const report = db.messages.insertMessage({
    type: 'worker_done',
    from: `dispatch:${dispatchId}`,
    to: `run:${dispatch.run_id}`,
    runId: dispatch.run_id,
    senderDispatchId: dispatchId,
    subject: 'Tidy done'
  })
  db.workerReports.settleWorkerReport({
    taskId: dispatch.task_id,
    dispatchId,
    outcome,
    result: report.subject,
    observation: workerReportObservation(report)
  })
  return report.id
}

const handoffsOnReport = (report: string, idle: boolean) =>
  readWorkerHandoffs(db, {
    botId: CEDAR,
    handles: chatHandles(CEDAR),
    reports: [report],
    idle,
    own: [report]
  })

it('keeps a handoff open until the chat consumes both workers’ reports', async () => {
  const handoff = handOver(MAPLE)
  const take = (id: string) => db.inbox.markAsReadAndDelivered([id], sessionMailTaker(CEDAR))
  take(handoff)
  turn(CEDAR, handoff)
  const [first, last] = [await start(), await start()].map((id) => acceptReport(id))
  const reported = (id: string) => handoffsOnReport(id, false)?.ids ?? []
  take(first)
  expect(reported(first)).toEqual([])
  take(last)
  expect(reported(last)).toEqual([handoff])
})

const REMOTE_SERVER = {
  environmentId: 'env_server',
  name: 'Server',
  peerFingerprint: 'fp_server',
  homePeerFingerprint: 'fp_home',
  pairingRevision: 1
}

function multiTurnBotSession(session = CEDAR) {
  let seq = 0
  let importSeq = 0
  const history: AgentJournalRenderItem[] = []
  const byTurn = new Map<string, AgentJournalRenderItem>()
  let latestTurn = { turnId: '', state: 'completed' }
  let submissions: object[] = []
  vi.spyOn(runtime.parts.bots.records, 'list').mockReturnValue([
    { ...botChat(CEDAR, CEDAR).bot, id: CEDAR, chatSessionId: session }
  ])
  vi.spyOn(orchestrationReader(), 'read').mockImplementation(async (connection, read, args) => {
    if (read === 'remoteWorkPending' && 'handles' in args) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runs the real remoteWorkPending query in-memory.
      return readRemoteWorkPending(connection, args) as never
    }
    if (read !== 'workerHandoffs' || !('reports' in args) || !('botId' in args)) {
      throw new Error(`Unexpected read: ${read}`)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runs the real workerHandoffs query in-memory.
    return readWorkerHandoffs(connection, args) as never
  })
  const reads = {
    input: async () => ({
      results: [
        { kind: 'newest-turn', turn: latestTurn },
        { kind: 'pending-submissions', submissions },
        { kind: 'waiting-person', answer: undefined }
      ]
    }),
    newestTurn,
    turnAttribution: async (id: string) => {
      if (id === issued.turnId) {
        return runningSource(session)
      }
      const opener = byTurn.get(id)
      return opener ? { opener, messages: [opener] } : { messages: [] }
    },
    operationWindow: async () => ({
      snapshot: { items: history, submissions: [] },
      complete: true
    }),
    acceptedSendOfRow: async () => undefined
  }
  const host = {
    deps: {
      store: {
        listRecords: () => [],
        getRecord: () => undefined,
        ...conversations
      }
    },
    conversation: async () => ({
      journal: { readInOrder: (read: (input: typeof reads) => Promise<void>) => read(reads) }
    }),
    journalReads: async () => reads
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: supplies only the host reads used by settlement.
  setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
  const take = (id: string) => db.inbox.markAsReadAndDelivered([id], sessionMailTaker(session))
  const recordTurn = (turnId: string, mailIds: string[] | null) => {
    const userItemId = `u_${turnId}`
    const opener = {
      ...message(userItemId, mailIds ?? []),
      sequence: (seq += 1)
    }
    byTurn.set(turnId, opener)
    history.push(
      opener,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal completed turn record read by endedChatTurnRow.
      {
        itemId: turnId,
        revision: 1,
        sequence: (seq += 1),
        observedAt: 1,
        body: { kind: 'turn', turnId, userItemId, state: 'completed', outcome: 'success' }
      } as AgentJournalRenderItem
    )
    latestTurn = { turnId, state: 'completed' }
    submissions = []
  }
  const openLink = (coordinatorOrcaSessionId: typeof CEDAR) =>
    openRemoteRunLink(db, chatRun(coordinatorOrcaSessionId, 'Remote garden').id, REMOTE_SERVER)
  const askerRun = `run:${chatRun(MAPLE, 'Maple asker').id}`
  return {
    openHandoffs: (turnId: string, count = 1) => {
      const ids = Array.from({ length: count }, () => {
        const id = `msg_handoff_${(handoffs += 1)}`
        db.botRequests.admitBotRequest({
          rootKey: id,
          fromBotId: MAPLE,
          toBotId: CEDAR,
          purpose: 'handoff',
          depth: 1,
          record: JSON.stringify({
            fromBotId: MAPLE,
            fromBotName: 'Maple',
            toBotId: CEDAR,
            toBotName: 'Cedar',
            purpose: 'handoff',
            depth: 1,
            askers: [],
            request: null,
            conversation: null
          }),
          message: {
            id,
            from: askerRun,
            to: `orca_session_id:${session}`,
            subject: 'Tidy the seed list',
            type: 'handoff'
          }
        })
        return id
      })
      ids.forEach(take)
      recordTurn(turnId, ids)
      return ids
    },
    completeLocalWorker: async (
      handoffId: string,
      outcome: 'succeeded' | 'failed' = 'succeeded'
    ) => {
      turn(session, handoffId)
      const reportId = acceptReport(await start({ session }), outcome)
      take(reportId)
      return reportId
    },
    take,
    startNext: (as: 'working' | 'pending') => {
      if (as === 'working') {
        latestTurn = { turnId: 't_next', state: 'running' }
      } else {
        submissions = [{}]
      }
    },
    openLink,
    placeRemote: (
      link: ReturnType<typeof openLink>,
      tag: string,
      creator: typeof CEDAR,
      started = true
    ) => {
      const taskId = `task_${tag}`
      const requestKey = `req_${tag}`
      const dispatchId = `ctx_${tag}`
      const reserved = reserveRemotePlacement(db, {
        link,
        taskId,
        requestKey,
        create: { spec: tag },
        creator: { kind: 'session', orcaSessionId: creator }
      })
      if (started) {
        recordRemoteStart(db, {
          conversationId: link.conversation_id,
          taskId,
          requestKey,
          dispatchId
        })
      }
      return { taskId, requestKey, dispatchId, sendAttempt: reserved.sendAttempt }
    },
    finishRemote: (link: ReturnType<typeof openLink>, taskId: string, dispatchId: string) => {
      const pin = remoteServerPin(REMOTE_SERVER)
      const mailId = `msg_remote_${dispatchId}`
      importRemoteOwnedItem(db, pin, {
        conversationId: link.conversation_id,
        sequence: (importSeq += 1),
        messageId: `state_${dispatchId}`,
        kind: 'worker_state',
        payload: JSON.stringify({
          v: 1,
          id: `state_${dispatchId}`,
          homeRunId: link.run_id,
          peerRunId: 'run_peer',
          dispatch: {
            id: dispatchId,
            taskId,
            status: 'completed',
            workerState: 'succeeded',
            lastFailure: null,
            agent: null
          },
          task: { status: 'completed', result: 'done' },
          correctedUnobservedPrompt: false,
          removed: null
        })
      })
      importRemoteOwnedItem(db, pin, {
        conversationId: link.conversation_id,
        sequence: (importSeq += 1),
        messageId: mailId,
        kind: 'worker_mail',
        payload: JSON.stringify({
          v: 1,
          id: mailId,
          homeRunId: link.run_id,
          peerRunId: 'run_peer',
          dispatchId,
          taskId,
          message: {
            from: `dispatch:${dispatchId}`,
            type: 'worker_done',
            subject: 'Remote done',
            body: 'done',
            payload: null,
            priority: 'normal',
            threadId: null
          }
        })
      })
      take(mailId)
      return mailId
    },
    runTurn: async (turnId: string, mailIds: string[] | null) => {
      recordTurn(turnId, mailIds)
      await settleBotRequestTurn(runtime, session, turnId, { outcome: 'success' })
    }
  }
}

it.each(['ordinary', 'displaced'] as const)(
  'holds handoffs across local worker reports during remote work and settles on the remote worker_done turn (%s)',
  async (flow) => {
    const chat = multiTurnBotSession()
    const [openId, answeredId] = chat.openHandoffs('t1', 2)
    db.botRequestOutcomes.recordBotAnswer(answeredId!)
    const reservedReport = await chat.completeLocalWorker(openId!)
    const dispatchedReport = await chat.completeLocalWorker(openId!)
    const link = chat.openLink(flow === 'displaced' ? CEDAR : BIRCH)
    const remote = chat.placeRemote(
      link,
      '0123456789ab',
      flow === 'displaced' ? BIRCH : CEDAR,
      false
    )
    if (flow === 'displaced') {
      await chat.runTurn('t_person', null)
    }
    const expectStillOpen = () => {
      expect(db.botRequestOutcomes.getBotRequestOutcome(openId!)).toBeNull()
      expect(db.botRequestOutcomes.getBotRequestOutcomeEnd(answeredId!)?.endedAt).toBeNull()
    }
    await chat.runTurn('t_local_reserved', [reservedReport])
    expectStillOpen()
    recordRemoteStart(db, {
      conversationId: link.conversation_id,
      taskId: remote.taskId,
      requestKey: remote.requestKey,
      dispatchId: remote.dispatchId
    })
    await chat.runTurn('t_local_dispatched', [dispatchedReport])
    expectStillOpen()
    const remoteReport = chat.finishRemote(link, remote.taskId, remote.dispatchId)
    await chat.runTurn('t_remote_done', [remoteReport])
    expect(db.botRequestOutcomes.getBotRequestOutcome(openId!)).toBe('unanswered')
    expect(db.botRequestOutcomes.getBotRequestOutcomeEnd(answeredId!)?.endedAt).toEqual(
      expect.any(String)
    )
  }
)

it('holds a cleared chat’s worker-report turn for its root’s remote work and releases non-reporting work', async () => {
  cleared = true
  const chat = multiTurnBotSession(CEDAR_CLEARED)
  for (const [i, release] of (
    ['never-sent', 'stopped', 'abandoned', 'closed-link', 'stale-run'] as const
  ).entries()) {
    const [handoff] = chat.openHandoffs(`open_${i}`)
    const holdReport = await chat.completeLocalWorker(handoff!)
    const releaseReport = await chat.completeLocalWorker(handoff!)
    const link = chat.openLink(release === 'closed-link' ? BIRCH : CEDAR)
    const remote = chat.placeRemote(
      link,
      `rel_${i}`,
      release === 'stale-run' ? BIRCH : CEDAR,
      release !== 'never-sent'
    )
    await chat.runTurn(`hold_${i}`, [holdReport])
    expect(db.botRequestOutcomes.getBotRequestOutcome(handoff!)).toBeNull()
    if (release === 'never-sent') {
      markRemotePlacementNeverSent(db, remote.taskId, remote.requestKey, remote.sendAttempt)
    } else if (release === 'stopped' || release === 'abandoned') {
      settleRemoteAttemptHere(db, remote.dispatchId, release)
    } else if (release === 'closed-link') {
      closeRemoteRunLink(db, link.conversation_id, 're-paired')
    } else {
      db.db
        .prepare('UPDATE runs SET consumer_generation = consumer_generation + 1 WHERE id = ?')
        .run(link.run_id)
    }
    await chat.runTurn(`release_${i}`, [releaseReport])
    expect(db.botRequestOutcomes.getBotRequestOutcome(handoff!)).toBe('unanswered')
  }
})

it.each(['succeeded', 'failed'] as const)(
  'settles every displaced handoff on one turn that takes a %s local and a remote report',
  async (outcome) => {
    const chat = multiTurnBotSession()
    const handoffs = chat.openHandoffs('t_open', 2)
    const localReport = await chat.completeLocalWorker(handoffs[0]!, outcome)
    const link = chat.openLink(CEDAR)
    const remote = chat.placeRemote(link, 'mixed_remote', CEDAR)
    await chat.runTurn('t_person', null)
    const remoteReport = chat.finishRemote(link, remote.taskId, remote.dispatchId)
    await chat.runTurn('t_reports', [localReport, remoteReport])
    expect(handoffs.map((id) => db.botRequestOutcomes.getBotRequestOutcome(id))).toEqual([
      'unanswered',
      'unanswered'
    ])
  }
)

it('settles a handoff held for remote work on the local report turn that leaves the chat idle', async () => {
  const chat = multiTurnBotSession()
  const [remoteHandoff] = chat.openHandoffs('t_open_remote')
  const link = chat.openLink(CEDAR)
  const remote = chat.placeRemote(link, 'remote_first', CEDAR)
  await chat.runTurn('t_remote_started', null)
  const [localHandoff] = chat.openHandoffs('t_open_local')
  turn(CEDAR, localHandoff!)
  const worker = await start()
  const outcomes = () =>
    [remoteHandoff, localHandoff].map((id) => db.botRequestOutcomes.getBotRequestOutcome(id!))
  await chat.runTurn('t_remote_done', [chat.finishRemote(link, remote.taskId, remote.dispatchId)])
  expect(outcomes()).toEqual([null, null])
  const report = acceptReport(worker)
  chat.take(report)
  await chat.runTurn('t_local_done', [report])
  expect(outcomes()).toEqual(['unanswered', 'unanswered'])
})

it('settles a reported handoff while pending mail holds a displaced one', async () => {
  const chat = multiTurnBotSession()
  const [displaced, reported] = chat.openHandoffs('t_open', 2)
  turn(CEDAR, reported!)
  const worker = await start()
  await chat.runTurn('t_person', null)
  db.botRequests.admitBotRequest({
    rootKey: 'msg_question',
    fromBotId: BIRCH,
    toBotId: CEDAR,
    purpose: 'question',
    depth: 0,
    record: '{}',
    message: { ...handoffMail(BIRCH, CEDAR), id: 'msg_question', type: 'question' }
  })
  const report = acceptReport(worker)
  chat.take(report)
  await chat.runTurn('t_report', [report])
  expect(
    [displaced, reported].map((id) => db.botRequestOutcomes.getBotRequestOutcome(id!))
  ).toEqual([null, 'unanswered'])
})

it.each(['working', 'pending'] as const)(
  'leaves a handoff to the next turn when one is %s once the paired-server check returns',
  async (next) => {
    const chat = multiTurnBotSession()
    chat.openLink(CEDAR)
    const [handoff] = chat.openHandoffs('t_open')
    const report = await chat.completeLocalWorker(handoff!)
    vi.spyOn(orchestrationReader(), 'read').mockImplementationOnce(async () => {
      chat.startNext(next)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the first read is remoteWorkPending, a boolean.
      return false as never
    })
    await chat.runTurn('t_report', [report])
    expect(db.botRequestOutcomes.getBotRequestOutcome(handoff!)).toBeNull()
    await chat.runTurn('t_next', null)
    expect(db.botRequestOutcomes.getBotRequestOutcome(handoff!)).toBe('unanswered')
  }
)

it('settles a turn’s own handoff when the paired-server check fails', async () => {
  const chat = multiTurnBotSession()
  chat.openLink(CEDAR)
  const [handoff] = chat.openHandoffs('t_open')
  const report = await chat.completeLocalWorker(handoff!)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(orchestrationReader(), 'read').mockRejectedValue(new Error('reader down'))
  await chat.runTurn('t_report', [report])
  expect(db.botRequestOutcomes.getBotRequestOutcome(handoff!)).toBe('unanswered')
})

it('recovers deferred handoffs once an unlinked worker reports and the chat goes idle, keeping active work and exclusions open', async () => {
  const handoff = handOver(MAPLE)
  const limitHeld = handOver(MAPLE)
  const peerOld = handOver(MAPLE)
  const otherChat = handOver(MAPLE, BIRCH)
  const take = (id: string) => db.inbox.markAsReadAndDelivered([id], sessionMailTaker(CEDAR))
  take(handoff)
  take(limitHeld)
  take(peerOld)
  db.inbox.markAsReadAndDelivered([otherChat], sessionMailTaker(BIRCH))
  db.botRequestOutcomes.saveHandoffLimit([limitHeld], CEDAR, 't1')
  db.peerMail.linkPeerMailMessage({
    conversationId: 'paired',
    peerFingerprint: 'peer',
    messageId: peerOld,
    senderLabel: 'Paired'
  })
  db.db
    .prepare("UPDATE messages SET created_at = datetime('now', '-2 days') WHERE id = ?")
    .run(peerOld)

  turn(CEDAR, handoff)
  const linked = await start()
  turn(CEDAR)
  const unlinked = await start()

  // Linked worker reports while unlinked worker still runs: handoff must stay open.
  const firstReport = acceptReport(linked)
  take(firstReport)
  expect(handoffsOnReport(firstReport, true)).toBeNull()

  // A report the turn was only pointed at and never read still holds the handoff.
  const secondReport = acceptReport(unlinked)
  expect(handoffsOnReport(secondReport, true)).toBeNull()

  // Once the turn took it whole, even before its send row is retired to read = 1, the deferred
  // handoff recovers while limitTurn, old paired handoff, and other chat stay untouched.
  db.structuredMailSends.reserveStructuredMailSend({
    mailbox_handle: db.inbox.getMessageById(secondReport)!.to_handle,
    message_id: secondReport,
    session_id: CEDAR,
    operation_id: 'second-report',
    minted_at_ms: 1
  })
  expect(handoffsOnReport(secondReport, false)).toBeNull()
  expect(handoffsOnReport(secondReport, true)).toEqual({
    ids: [handoff],
    answered: [],
    old: [],
    otherReports: []
  })
  take(secondReport)

  // With an in-flight sibling report alongside a linked report, settle only the linked handoff
  // and keep otherReports so reservation checks still pass for it.
  const h1 = handOver(MAPLE)
  const h2 = handOver(MAPLE)
  take(h1)
  take(h2)
  turn(CEDAR, h1)
  const w1 = await start()
  turn(CEDAR, h2)
  const w2 = await start()
  const r1 = acceptReport(w1)
  const r2 = acceptReport(w2)
  take(r1)
  expect(handoffsOnReport(r1, true)).toEqual({ ids: [h1], otherReports: [r2] })

  // A delivered, unreserved status does not block settling both the linked and deferred handoffs,
  // and an old paired handoff whose own worker just reported still settles through its report.
  take(r2)
  const shown = db.messages.insertMessage({
    type: 'status',
    from: `orca_session_id:${MAPLE}`,
    to: `orca_session_id:${CEDAR}`,
    subject: 'Shown'
  })
  db.db.prepare("UPDATE messages SET delivered_at = datetime('now') WHERE id = ?").run(shown.id)
  expect(handoffsOnReport(r1, true)).toEqual({
    ids: [h1, handoff, h2],
    answered: [],
    old: [],
    otherReports: []
  })

  db.peerMail.linkPeerMailMessage({
    conversationId: 'paired2',
    peerFingerprint: 'peer2',
    messageId: h2,
    senderLabel: 'Paired'
  })
  db.db.prepare("UPDATE messages SET created_at = datetime('now', '-2 days') WHERE id = ?").run(h2)
  expect(handoffsOnReport(r2, false)).toEqual({ ids: [h2], otherReports: [shown.id] })
})
