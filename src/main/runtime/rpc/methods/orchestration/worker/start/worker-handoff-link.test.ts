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
import { readHandedOverBy } from './worker-handoff-link'

const MAPLE = testOrcaSessionId('00000001')
const CEDAR = testOrcaSessionId('00000002')
const BIRCH = testOrcaSessionId('00000003')
const CEDAR_CLEARED = testOrcaSessionId('00000004')

const h = createOrchestrationRpcHarness()
let db: OrchestrationDb
let runtime: OrcaRuntimeService
let journals: Record<string, AgentJournalRenderItem[]>
let cleared: boolean

beforeEach(() => {
  ;({ db, runtime } = h.setup(false))
  journals = {}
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
    journalReads: async (id: string) => ({
      operationWindow: async () => ({
        complete: true,
        snapshot: { items: journals[id] ?? [], submissions: [] }
      })
    })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the record store and the journal window are read.
  setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
  vi.spyOn(runtime.parts.chatHost, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)
})
afterEach(() => {
  setStructuredAgentSessionHost(null)
  vi.restoreAllMocks()
  h.cleanup()
})

const handOver = (from: string, to = CEDAR) =>
  db.messages.insertMessage({
    from: `orca_session_id:${from}`,
    to: `orca_session_id:${to}`,
    subject: 'Tidy the seed list',
    type: 'handoff'
  }).id

/** Cedar's running turn: the mail it took, or its owner's own message with none. */
function turn(session: string, ...mail: string[]) {
  journals[session] = runningTurnItems({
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
  })
}

async function start(
  options: { session?: string; followUpOf?: string; originRef?: string; madeBy?: string } = {}
) {
  const { session = CEDAR, followUpOf, originRef, madeBy } = options
  const handedOverBy = await readHandedOverBy(
    runtime,
    db,
    session,
    originRef ? { origin: originRef, itemMadeByChat: madeBy } : undefined
  )
  const run = db.runs.createRun({
    objective: 'Garden',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: CEDAR
  })
  return db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'session', orcaSessionId: CEDAR },
    maxDepth: 5,
    taskSpec: 'Tidy',
    taskRunId: run.id,
    startOptions: {},
    handedOverBy,
    followUpOf,
    originRef
  }).dispatch.id
}

/** A worker's report to the chat that started it. */
const report = (dispatch: string) =>
  db.messages.insertMessage({
    from: 'term_worker',
    to: `orca_session_id:${CEDAR}`,
    subject: 'Done',
    type: 'worker_done',
    senderDispatchId: dispatch
  }).id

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

it('keeps handoffs of two chats apart while both are open, through reports and items', async () => {
  const maple = handOver(MAPLE)
  const birch = handOver(BIRCH)
  turn(CEDAR, maple)
  const worker = await start({ originRef: 'bot-item:one' })
  turn(CEDAR, birch)
  await start()
  // Later turns: the first worker's report, then an owner's message on the same item.
  turn(CEDAR, report(worker))
  await start()
  turn(CEDAR)
  await start({ originRef: 'bot-item:one' })
  await start({ originRef: 'bot-item:two', madeBy: BIRCH })
  expect(pill(MAPLE)).toEqual([[CEDAR, 3]])
  expect(pill(BIRCH)).toEqual([[CEDAR, 2]])
})

it('leaves out an unrelated worker reporting after the handoff, and counts its follow-up for the handoff', async () => {
  turn(CEDAR)
  const older = await start()
  turn(CEDAR, handOver(MAPLE))
  await start()
  turn(CEDAR, report(older))
  await start()
  expect(pill(MAPLE)).toEqual([[CEDAR, 1]])
  db.db.prepare("UPDATE worker_dispatches SET state = 'succeeded' WHERE dispatch_id = ?").run(older)
  turn(CEDAR, handOver(MAPLE))
  await start({ followUpOf: older })
  expect(pill(MAPLE)).toEqual([[CEDAR, 2]])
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
  db.db
    .prepare("UPDATE worker_dispatches SET state = 'succeeded' WHERE dispatch_id = ?")
    .run(worker)
  expect(pill(MAPLE)).toEqual([])
})
