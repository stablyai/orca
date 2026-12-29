import { pairedOrchestrationPeers } from '../../../../../orchestration/federation/environment-transport'
import { ORCHESTRATION_REPLAY_ONLY_CONTRACT_VERSION } from '#shared/orchestration/orchestration-runtime-capabilities'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import { startRemoteOwnedWorker } from '../../../../../orchestration/federation/remote-owned/remote-owned-start'
import { getRemotePlacement } from '../../../../../orchestration/db/remote-owned/remote-placement-hold'
import { WorkerStartParams } from '#shared/rpc-contract/orchestration/orchestration-worker-start-params'
import { afterEach, expect, it, vi } from 'vitest'
import { createOrchestrationRpcHarness } from '../../rpc-test-harness'
import { runtimeBotGroups } from '../../../../../../bots/groups/bot-group-runtime'
import type { BotGroupTurn } from '../../../../../../../shared/bots/groups/bot-group'
import type { AgentMessageSource } from '../../../../../../../shared/agent-session/journal/agent-session-message-source'
import {
  groupPeerScope,
  narrowGroupMailBatch
} from '../../../../../../bots/groups/bot-group-peer-requests'
import { readNewestBotActingTurn } from '../../../../../../bots/turns/bot-acting-turn-read'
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
import { readTestHostJournal } from '../../../../../../native-chat/agent-session-journal/chat-reads/journal-observation.test-support'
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

const leadTurn = (operationId: string): BotGroupTurn => ({
  operationId,
  botId: 'lead',
  botName: 'Lead',
  avatar: null,
  agent: 'codex',
  sessionId: COORD
})

/** The room, with the owner's request that the lead's turn running `operationId` serves. */
function putRoom(groups: ReturnType<typeof runtimeBotGroups>, operationId: string) {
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
  return groups.store.append({
    id: 'owner-request',
    groupId: 'room',
    author: { kind: 'owner' },
    text: 'Ask Engineer to implement pretty output',
    createdAt: 0,
    turns: [leadTurn(operationId)]
  })
}

/** A room whose lead, in its turn for the owner's request or the last of `wakes` turns it woke
 *  itself in after it, starts a worker that asks it a question. With `directSend`, a send the room
 *  never made opened a turn between the room's turn and the wakes. */
async function askFromRoomWorker(wakes: number, { directSend = false } = {}) {
  const current = await createQueuedMessageTestRig({ sessionId: COORD })
  rig = current
  setStructuredAgentSessionHost(current.host)
  const { db, runtime, ctx } = h.setup(false)
  vi.spyOn(runtime.parts.bots.records, 'list').mockReturnValue([])
  vi.spyOn(runtime.parts.chatHost, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)
  vi.spyOn(runtime.parts.catalog, 'showManagedTerminalWorkspace').mockResolvedValue(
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
  putRoom(groups, operationId)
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
  const run = db.runs.createRun({
    objective: 'Pretty output',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: COORD
  })
  const task = db.tasks.createTask({ spec: 'Implement pretty output', runId: run.id })
  const questions = () =>
    db.inbox.getAllMessagesForHandle(`run:${run.id}`).filter((mail) => mail.type === 'question')
  current.dispatch.mockResolvedValue({
    state: 'accepted',
    providerIdentity: {
      provider: 'codex',
      threadId: 'engineer-thread',
      turnId: 'engineer-work',
      ordinal: 0
    }
  })
  const start = h.call(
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
  if (directSend) {
    await expect(start).rejects.toMatchObject({ code: 'invalid_argument' })
    expect(db.dispatches.getDispatchContext(task.id)).toBeUndefined()
    const connection = {
      endpoint: 'ws://localhost',
      hostPublicKeyB64: 'cGVlcg==',
      credential: { kind: 'token', deviceToken: 'test-token' }
    } as const
    vi.spyOn(runtime.parts.orchestration, 'resolveOrchestrationWorkerServer').mockResolvedValue({
      environmentId: 'env_server',
      name: 'server',
      ...pairedOrchestrationPeers(connection.hostPublicKeyB64, connection.credential.deviceToken),
      pairingRevision: 1
    })
    vi.spyOn(runtime.parts.orchestration, 'ensureOrchestrationFederationRelay').mockImplementation(
      () => {}
    )
    const remote = vi
      .spyOn(runtime.parts.orchestration, 'callOrchestrationWorkerServer')
      .mockResolvedValue({
        runtimeId: 'rt_server',
        capabilities: []
      })
    const startRemote = () =>
      startRemoteOwnedWorker(
        runtime,
        WorkerStartParams.parse({
          from: coordinator.address,
          on: 'server',
          run: run.id,
          task: task.id,
          agent: 'codex',
          worktree: 'id:repo::worktree'
        }),
        { runtime, orchestrationCaller: coordinator },
        'req_group'
      )
    await expect(startRemote()).rejects.toMatchObject({
      code: 'invalid_argument',
      message: expect.stringContaining('no active room request')
    })
    expect(getRemotePlacement(db, task.id)).toBeUndefined()
    expect(db.tasks.getTask(task.id)?.status).toBe(task.status)
    const capture = vi.spyOn(groups, 'captureLiveOperation').mockResolvedValueOnce(operationId)
    remote.mockImplementationOnce(async (...args) => {
      expect(getRemotePlacement(db, task.id)?.never_sent_at).toBeTruthy()
      const guard = await args[5]?.prepareGuard?.(connection)
      expect(guard?.()).toBe(true)
      expect(getRemotePlacement(db, task.id)?.never_sent_at).toBeNull()
      throw new OrchestrationError('operation_unknown', 'lost reply')
    })
    await expect(startRemote()).rejects.toMatchObject({ code: 'operation_unknown' })
    expect(getRemotePlacement(db, task.id)?.state).toBe('reserved')
    const receipt = { state: 'ready', dispatchId: 'ctx_123456abcdef', taskId: task.id }
    remote.mockResolvedValue(receipt)
    await expect(startRemote()).resolves.toMatchObject(receipt)
    expect(getRemotePlacement(db, task.id)?.state).toBe('accepted')
    expect(db.botGroups.messages.getBotGroupWorkerOperation(receipt.dispatchId)).toBe(operationId)
    remote.mockRejectedValueOnce(new OrchestrationError('retry_not_replayable', 'receipt expired'))
    await expect(startRemote()).rejects.toMatchObject({ code: 'retry_not_replayable' })
    expect(capture).toHaveBeenCalledOnce()
    expect(
      remote.mock.calls.slice(-2).map((call) => call[4]?.orchestrationContractVersion)
    ).toEqual([
      ORCHESTRATION_REPLAY_ONLY_CONTRACT_VERSION,
      ORCHESTRATION_REPLAY_ONLY_CONTRACT_VERSION
    ])
    return { current, groups, questions, operationId }
  }
  expect(await start).toMatchObject({ state: 'ready' })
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

it('refuses a worker before dispatch when the newest turn has no room request', async () => {
  const { groups, questions } = await askFromRoomWorker(1, { directSend: true })
  expect(await groups.captureLiveOperation(COORD)).toBeNull()
  expect(questions()).toEqual([])
})

const MAIL: AgentMessageSource = {
  kind: 'agent',
  senders: [],
  orchestration: { message: 'mail-notice', mailbox: 'term_b', dispatchId: null, messages: [] }
}

/** The room's turn as deliverTurn sends it, then a turn Orca's continue after a usage limit opened
 *  (sent by the host, naming no sender), or with `person`, a send the room never made. */
async function roomTurnThenContinue({ person = false } = {}) {
  const current = await createQueuedMessageTestRig({ sessionId: COORD })
  rig = current
  setStructuredAgentSessionHost(current.host)
  const { runtime } = h.setup(false)
  vi.spyOn(runtime.parts.chatHost, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)
  const groups = runtimeBotGroups(runtime)
  const roomId = await current.workingSend({ internal: true, personsMessage: true })
  expect(await current.submission(roomId)).toMatchObject({
    origin: 'host',
    source: { kind: 'user' }
  })
  await current.settleAccepted(roomId, 'room-turn')
  await writeLeadTurn(current, 'room-turn', 'completed', roomId)
  const continueId = await current.workingSend(person ? undefined : { internal: true })
  await current.settleAccepted(continueId, 'continue-turn')
  const owner = putRoom(groups, roomId)
  // The continue's own row: the acting turn a peer send in it, or a turn reading back to it, names.
  // The lead's acting turn as a peer send captures it, before its scope is read.
  const sendingTurn = async () =>
    readNewestBotActingTurn(await current.host.journalReads(COORD), ACTING_LOOKUPS)
  const scope = async (sending?: Parameters<typeof groupPeerScope>[3]) =>
    groupPeerScope(groups, COORD, 'other', sending ?? (await sendingTurn()))
  return { current, groups, owner, roomId, continueId, scope, sendingTurn }
}

const ACTING_LOOKUPS = {
  requestIdsOf: () => [],
  botRequestActsFor: () => null,
  conversationActsFor: [],
  conversationWorkspaceId: null
}

/** A mail turn woken by a worker report, after the turn `roomTurnThenContinue` opened. */
async function mailTurnAfter(person: boolean) {
  const opened = await roomTurnThenContinue({ person })
  const { current, groups, owner, continueId } = opened
  await writeLeadTurn(current, 'continue-turn', 'completed', continueId)
  // A worker report the mail lane sends into the idle chat: no card, naming its sender.
  const mailId = await current.workingSend({ internal: true, from: MAIL })
  expect(await current.submission(mailId)).toMatchObject({
    origin: 'host',
    source: { kind: 'agent' }
  })
  await current.settleAccepted(mailId, 'mail-turn')
  await writeLeadTurn(current, 'mail-turn', 'running', mailId)
  // The room's line for the worker report that woke the lead, as reserveGroupMailTurn saves it.
  groups.store.append({
    id: `mail:${COORD}:report`,
    groupId: 'room',
    author: { kind: 'bot', id: 'lead', name: 'Lead' },
    text: 'Lead followed up',
    createdAt: 1,
    rootRequestId: owner.id,
    rootSequence: owner.sequence,
    turns: [{ ...leadTurn(mailId), mailbox: true }]
  })
  return { ...opened, mailId }
}

it("still refuses a mail turn's peer send reading back to a send the room never made", async () => {
  const { scope } = await mailTurnAfter(true)
  await expect(scope()).rejects.toThrow(
    'The original group request is stopped or cannot be verified.'
  )
})
