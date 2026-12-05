import { afterEach, expect, it, vi } from 'vitest'
import { createOrchestrationRpcHarness } from '../../rpc-test-harness'
import { runtimeBotGroups } from '../../../../../../bots/bot-group-runtime'
import { narrowGroupMailBatch } from '../../../../../../bots/bot-group-peer-requests'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_NOW,
  HOST_TEST_THREAD,
  hostTestAttachParams,
  hostTestOperationId
} from '../../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { setStructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { readTestHostJournal } from '../../../../../../native-chat/agent-session-journal/journal-observation.test-support'
import { testOrcaSessionId } from '../../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import type { OrchestrationSessionCaller } from '../../../../../orchestration/addressing/orchestration-caller-identity'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../../../../../../shared/agent-session/journal/agent-session-journal-item-key'

const COORD = testOrcaSessionId('bot-group-member-lead')
const WORKER = testOrcaSessionId('engineer-home')
const OTHER = 'bot-group-member-other'
const QUESTION = 'Should pretty output use four spaces?'
const h = createOrchestrationRpcHarness()
let rig: QueuedMessageTestRig | undefined

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  rig = undefined
  h.cleanup()
  vi.restoreAllMocks()
})

const caller = (sessionId: typeof COORD): OrchestrationSessionCaller => ({
  sessionId,
  orcaSessionId: sessionId,
  address: `orca_session_id:${sessionId}`,
  terminalHandle: null,
  paneKey: null,
  workspaceId: HOST_TEST_LOCATION.workspaceId
})

/** Writes the coordinator's record of one turn: the room's send opened it, or, naming itself,
 *  nothing did (the agent woke itself, as on a background task's end). */
async function writeLeadTurn(
  current: QueuedMessageTestRig,
  turnId: string,
  state: 'running' | 'completed',
  openedBy?: string
): Promise<void> {
  const identity = { provider: 'codex' as const, threadId: HOST_TEST_THREAD, turnId, ordinal: 0 }
  current.providerEvents().appendLifecycleBatch!(
    `${turnId}:${state}`,
    [
      {
        kind: 'item',
        identity,
        body: {
          kind: 'turn',
          turnId,
          userItemId: openedBy
            ? agentJournalSubmissionKey(openedBy)
            : agentJournalItemKey(identity),
          state,
          startedAt: HOST_TEST_NOW,
          ...(state === 'running' ? {} : { completedAt: HOST_TEST_NOW + 1 })
        },
        turnScope: AGENT_JOURNAL_THREAD_SCOPE
      }
    ],
    { lifecycle: true }
  )
  await current.host.flushStreamedEvents(COORD)
}

/** A room whose lead, in its turn for the owner's request or the last of `wakes` turns it woke
 *  itself in after it, starts a worker that asks it a question. With `directSend`, a send the room
 *  never made opened a turn between the room's turn and the wakes. */
async function askFromRoomWorker(wakes: number, { directSend = false } = {}) {
  const current = await createQueuedMessageTestRig({ sessionId: COORD })
  rig = current
  setStructuredAgentSessionHost(current.host)
  const { db, runtime, ctx } = h.setup(false)
  vi.spyOn(runtime.bots, 'list').mockReturnValue([])
  vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)
  vi.spyOn(runtime, 'showManagedTerminalWorkspace').mockResolvedValue(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reuse reads only these workspace identifiers.
    { id: HOST_TEST_LOCATION.workspaceId, repoId: 'repo' } as never
  )
  const groups = runtimeBotGroups(runtime)
  const recordWorker = vi.spyOn(groups, 'recordWorker')
  const operationId = await current.workingSend()
  await current.settleAccepted(operationId, 'lead-turn')
  if (wakes > 0) {
    await writeLeadTurn(current, 'lead-running', 'completed', operationId)
    if (directSend) {
      const directId = await current.workingSend()
      await current.settleAccepted(directId, 'direct-turn')
      await writeLeadTurn(current, 'lead-direct', 'completed', directId)
    }
    // Each wake reads back past the earlier ones: no message opened any of them.
    for (let wake = 1; wake < wakes; wake++) {
      await writeLeadTurn(current, `lead-waited-${wake}`, 'completed')
    }
    await writeLeadTurn(current, 'lead-woken', 'running')
  } else {
    await writeLeadTurn(current, 'lead-running', 'running', operationId)
  }
  groups.store.put({
    id: 'room',
    name: 'Engineering',
    hostId: 'local',
    revision: 1,
    folder: '/work/project',
    folderWorkspaceId: HOST_TEST_LOCATION.workspaceId,
    createdAt: 0,
    members: [
      { botId: 'lead', sessionId: COORD },
      { botId: 'other', sessionId: OTHER }
    ],
    replyMode: { kind: 'all' }
  })
  groups.store.append({
    id: 'owner-request',
    groupId: 'room',
    author: { kind: 'owner' },
    text: 'Ask Engineer to implement pretty output',
    createdAt: 0,
    turns: [
      {
        operationId,
        botId: 'lead',
        botName: 'Lead',
        avatar: null,
        agent: 'codex',
        sessionId: COORD
      }
    ]
  })
  const attached = await current.host.attach(
    QUEUED_RIG_CALLER,
    hostTestAttachParams(null, {
      envelope: {
        sessionId: WORKER,
        clientOperationId: hostTestOperationId(),
        expectedRuntimeFence: null,
        payloadFingerprint: ''
      },
      providerHandle: { kind: 'codex', threadId: 'engineer-thread' }
    })
  )
  expect(attached).toMatchObject({ ok: true })
  const coordinator = caller(COORD)
  const run = db.createRun({
    objective: 'Pretty output',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: COORD
  })
  const task = db.createTask({ spec: 'Implement pretty output', runId: run.id })
  const questions = () =>
    db.getAllMessagesForHandle(`run:${run.id}`).filter((mail) => mail.type === 'question')
  current.dispatch.mockResolvedValue({
    state: 'accepted',
    providerIdentity: {
      provider: 'codex',
      threadId: 'engineer-thread',
      turnId: 'engineer-work',
      ordinal: 0
    }
  })
  const result = await h.call(
    'orchestration.workerStart',
    {
      run: run.id,
      task: task.id,
      from: coordinator.address,
      terminal: `orca_session_id:${WORKER}`,
      keepOpen: true
    },
    { ...ctx, orchestrationCaller: coordinator }
  )
  expect(result).toMatchObject({ state: 'ready' })
  // The worker is bound to its room request after the start RPC returns.
  expect(recordWorker).toHaveBeenCalledOnce()
  await recordWorker.mock.results[0]?.value
  await h.call(
    'orchestration.ask',
    { from: `orca_session_id:${WORKER}`, question: QUESTION, wait: false },
    { ...ctx, orchestrationCaller: caller(WORKER) }
  )
  return { current, groups, questions, operationId }
}

/** The newest-turns sizes of the lead's journal reads from now on (undefined for its turn's own). */
function spyNewestTurnReads(current: QueuedMessageTestRig): (number | undefined)[] {
  const newestTurns: (number | undefined)[] = []
  const journalReads = current.host.journalReads
  vi.spyOn(current.host, 'journalReads').mockImplementation(async (sessionId) => {
    const reads = await journalReads(sessionId)
    return {
      ...reads,
      operationWindow: (anchors, options) => {
        newestTurns.push(anchors.latestTurns)
        return reads.operationWindow(anchors, options)
      }
    }
  })
  return newestTurns
}

it('delivers a reused chat question only to the group member that assigned it', async () => {
  const { current, groups, questions, operationId } = await askFromRoomWorker(0)
  expect(await groups.captureLiveOperation(COORD)).toBe(operationId)
  expect(
    narrowGroupMailBatch(groups, COORD, questions()).messages.map((mail) => mail.body)
  ).toEqual([QUESTION])
  expect(narrowGroupMailBatch(groups, OTHER, questions()).messages).toEqual([])
  expect(
    (await readTestHostJournal(current.host, COORD)).items.filter(
      (item) => item.body.kind === 'agent-start'
    )
  ).toEqual([])
})

it.each([2, 10])(
  'delivers a question from a worker started %i wakes after the room turn',
  async (wakes) => {
    const { current, groups, questions, operationId } = await askFromRoomWorker(wakes)
    expect(
      narrowGroupMailBatch(groups, COORD, questions()).messages.map((mail) => mail.body)
    ).toEqual([QUESTION])
    expect(narrowGroupMailBatch(groups, OTHER, questions()).messages).toEqual([])
    const newestTurns = spyNewestTurnReads(current)
    // The turn it woke itself in continues the room request its last room turn served.
    expect(await groups.captureLiveOperation(COORD)).toBe(operationId)
    // The turn's own window reaches back to the room's prompt: no newest-turns read.
    expect(newestTurns).toEqual([undefined])
  }
)

it('binds no room request when a send the room never made opened the newest turn', async () => {
  const { groups, questions } = await askFromRoomWorker(1, { directSend: true })
  expect(await groups.captureLiveOperation(COORD)).toBeNull()
  expect(narrowGroupMailBatch(groups, COORD, questions()).messages).toEqual([])
})
