import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { createOrchestrationRpcHarness } from '../../rpc-test-harness'
import { botChat } from '../../federation/sending-bot-turn.test-fixture'
import { setStructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import { readWorkerDock } from '../../../../../orchestration/dock/worker-dock-read'
import { readWorkerHandoffs } from '../../../../../orchestration/db/bot-requests/worker-handoff-reports'
import { openRemoteRunLink } from '../../../../../orchestration/db/remote-owned/remote-run-links'
import {
  recordRemoteStart,
  reserveRemotePlacement
} from '../../../../../orchestration/db/remote-owned/remote-placements'
import { recordRemoteDispatchState } from '../../../../../orchestration/db/remote-owned/remote-dispatch-records'
import { chatHandles } from '../../messaging/bot-status-waiting-ask'
import { sessionMailTaker } from '../../../../../orchestration/db/messages/mail-taker'
import { workerReportObservation } from '../../../../../orchestration/workers/reports/worker-report-observation'
import { handoffOfWorkerStart } from './worker-handoff-link'

const MAPLE = testOrcaSessionId('00000001')
const CEDAR = testOrcaSessionId('00000002')
const BIRCH = testOrcaSessionId('00000003')
const CEDAR_CLEARED = testOrcaSessionId('00000004')

const h = createOrchestrationRpcHarness()
let db: OrchestrationDb
let runtime: OrcaRuntimeService
/** Each chat's running turn: the message that opened it, then those it took later. */
let turns: Record<string, AgentJournalRenderItem[]>
let cleared: boolean
let handoffs = 0

beforeEach(() => {
  ;({ db, runtime } = h.setup(false))
  turns = {}
  cleared = false
  const records = () =>
    [MAPLE, CEDAR, BIRCH, CEDAR_CLEARED].map((id) => {
      const { record } = botChat(id, id)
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
  const host = {
    deps: {
      store: {
        getConversation: (id: string) => records().find((r) => r.sessionId === id) ?? null,
        listConversations: records
      }
    },
    journalReads: async (id: string) => {
      const [opener = null, ...later] = turns[id] ?? []
      return {
        newestTurn: async () => ({ turnId: 'p1', state: 'running' }),
        turnAttribution: async () => ({ opener, messages: opener ? [opener, ...later] : [] })
      }
    }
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
  const item = {
    itemId,
    revision: 1,
    sequence: 1,
    observedAt: 1,
    body: {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'go' }],
      ...(mail.length > 0
        ? {
            from: {
              kind: 'agent',
              orchestration: {
                message: 'mail-notice',
                messages: mail.map((messageId) => ({ messageId }))
              }
            }
          }
        : {})
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a journal row with only the fields read here.
  return item as AgentJournalRenderItem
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
  const handoffMessageId =
    followUpOf || retryOf
      ? undefined
      : await handoffOfWorkerStart(runtime, db, session, { item, named })
  const earlier = retryOf ? db.dispatches.getDispatchContextById(retryOf) : undefined
  return db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'session', orcaSessionId: CEDAR },
    maxDepth: 5,
    ...(earlier ? { taskId: earlier.task_id } : { taskSpec: 'Tidy' }),
    taskRunId: earlier?.run_id ?? cedarRun().id,
    startOptions: {},
    handoffMessageId,
    followUpOf,
    retryOf
  }).dispatch.id
}

const cedarRun = () =>
  db.runs.createRun({
    objective: 'Garden',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: CEDAR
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
  const run = cedarRun()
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

it('keeps a handoff open until the chat consumes both workers’ reports', async () => {
  const handoff = handOver(MAPLE)
  const take = (id: string) => db.inbox.markAsReadAndDelivered([id], sessionMailTaker(CEDAR))
  take(handoff)
  turn(CEDAR, handoff)
  const workers = [await start(), await start()]
  const [first, last] = workers.map((dispatchId) => {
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
      outcome: 'succeeded',
      result: report.subject,
      observation: workerReportObservation(report)
    })
    return report.id
  })
  const reported = (id: string) =>
    readWorkerHandoffs(db, {
      botId: CEDAR,
      handles: chatHandles(CEDAR),
      reports: [id],
      idle: false
    })?.ids ?? []
  take(first)
  expect(reported(first)).toEqual([])
  take(last)
  expect(reported(last)).toEqual([handoff])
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
  const reportOf = (dispatchId: string) => {
    const dispatch = db.dispatches.getDispatchContextById(dispatchId)!
    const report = db.messages.insertMessage({
      type: 'worker_done',
      from: `dispatch:${dispatchId}`,
      to: `run:${dispatch.run_id}`,
      runId: dispatch.run_id,
      senderDispatchId: dispatchId,
      subject: 'Done'
    })
    db.workerReports.settleWorkerReport({
      taskId: dispatch.task_id,
      dispatchId,
      outcome: 'succeeded',
      result: report.subject,
      observation: workerReportObservation(report)
    })
    return report.id
  }

  // Linked worker reports while unlinked worker still runs: handoff must stay open.
  const firstReport = reportOf(linked)
  take(firstReport)
  expect(
    readWorkerHandoffs(db, {
      botId: CEDAR,
      handles: chatHandles(CEDAR),
      reports: [firstReport],
      idle: true,
      own: [firstReport]
    })
  ).toBeNull()

  // Unlinked worker reports and chat becomes idle (even while own report is still read = 0):
  // deferred handoff recovers while limitTurn, old paired handoff, and other chat stay untouched.
  const secondReport = reportOf(unlinked)
  expect(
    readWorkerHandoffs(db, {
      botId: CEDAR,
      handles: chatHandles(CEDAR),
      reports: [secondReport],
      idle: false,
      own: [secondReport]
    })
  ).toBeNull()
  expect(
    readWorkerHandoffs(db, {
      botId: CEDAR,
      handles: chatHandles(CEDAR),
      reports: [secondReport],
      idle: true,
      own: [secondReport]
    })
  ).toEqual({ ids: [handoff], answered: [], old: [], otherReports: [] })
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
  const r1 = reportOf(w1)
  const r2 = reportOf(w2)
  take(r1)
  expect(
    readWorkerHandoffs(db, {
      botId: CEDAR,
      handles: chatHandles(CEDAR),
      reports: [r1],
      idle: true,
      own: [r1]
    })
  ).toEqual({ ids: [h1], otherReports: [r2] })

  // A delivered, unreserved status does not block settling both the linked and deferred handoffs;
  // pending remote work only blocks the additional chat-wide handoffs, while an old paired handoff
  // whose own worker just reported still settles through the linked-report path.
  take(r2)
  const shown = db.messages.insertMessage({
    type: 'status',
    from: `orca_session_id:${MAPLE}`,
    to: `orca_session_id:${CEDAR}`,
    subject: 'Shown'
  })
  db.db.prepare("UPDATE messages SET delivered_at = datetime('now') WHERE id = ?").run(shown.id)
  expect(
    readWorkerHandoffs(db, {
      botId: CEDAR,
      handles: chatHandles(CEDAR),
      reports: [r1],
      idle: true,
      own: [r1]
    })
  ).toEqual({ ids: [h1, handoff, h2], answered: [], old: [], otherReports: [] })

  const link = openRemoteRunLink(db, cedarRun().id, {
    environmentId: 'env_s',
    name: 'S',
    peerFingerprint: 'fp_s',
    homePeerFingerprint: 'fp_h',
    pairingRevision: 1
  })
  reserveRemotePlacement(db, {
    link,
    taskId: 'task_rm1',
    requestKey: 'rm1',
    create: { spec: 'w' },
    creator: { kind: 'session', orcaSessionId: CEDAR }
  })
  expect(
    readWorkerHandoffs(db, {
      botId: CEDAR,
      handles: chatHandles(CEDAR),
      reports: [r1],
      idle: true,
      own: [r1]
    })
  ).toEqual({ ids: [h1], otherReports: [shown.id] })
  expect(
    readWorkerHandoffs(db, {
      botId: CEDAR,
      handles: chatHandles(CEDAR),
      reports: [secondReport],
      idle: true,
      own: [secondReport]
    })
  ).toBeNull()
  recordRemoteStart(db, {
    conversationId: link.conversation_id,
    taskId: 'task_rm1',
    requestKey: 'rm1',
    dispatchId: 'ctx_rm1'
  })
  expect(
    readWorkerHandoffs(db, {
      botId: CEDAR,
      handles: chatHandles(CEDAR),
      reports: [r1],
      idle: true,
      own: [r1]
    })
  ).toEqual({ ids: [h1], otherReports: [shown.id] })
  recordRemoteDispatchState(db, 'ctx_rm1', {
    status: 'completed',
    worker_state: 'succeeded',
    last_failure: null,
    agent: null
  })

  db.peerMail.linkPeerMailMessage({
    conversationId: 'paired2',
    peerFingerprint: 'peer2',
    messageId: h2,
    senderLabel: 'Paired'
  })
  db.db.prepare("UPDATE messages SET created_at = datetime('now', '-2 days') WHERE id = ?").run(h2)
  expect(
    readWorkerHandoffs(db, {
      botId: CEDAR,
      handles: chatHandles(CEDAR),
      reports: [r2],
      idle: false,
      own: [r2]
    })
  ).toEqual({ ids: [h2], otherReports: [shown.id] })
})
