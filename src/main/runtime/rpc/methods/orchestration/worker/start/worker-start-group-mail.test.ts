import { pairedOrchestrationPeers } from '../../../../../orchestration/federation/environment-transport'
import { ORCHESTRATION_REPLAY_ONLY_CONTRACT_VERSION } from '../../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import { startRemoteOwnedWorker } from '../../../../../orchestration/federation/remote-owned/remote-owned-start'
import { getRemotePlacement } from '../../../../../orchestration/db/remote-owned/remote-placement-hold'
import { WorkerStartParams } from '../../../../../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'
import { afterEach, expect, it, vi } from 'vitest'
import { deliver } from '../../../../../../bots/bot-chat-delivery'
import { sendRunAgain } from '../../../bots-run-send-again'
import { deliverTurn } from '../../../../../../bots/bot-group-delivery'
import { makeBot } from '../../../../../../bots/bot-finished-chat-close.test-fixture'
import { messageWords } from '../../../../../../../shared/agent-session/lifecycle/stopping/agent-session-stopped-history'
import { eventually } from '../../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { createOrchestrationRpcHarness } from '../../rpc-test-harness'
import { runtimeBotGroups } from '../../../../../../bots/bot-group-runtime'
import type { BotGroupTurn } from '../../../../../../../shared/bots/bot-group'
import type { AgentMessageSource } from '../../../../../../../shared/agent-session/journal/agent-session-message-source'
import {
  groupPeerScope,
  narrowGroupMailBatch
} from '../../../../../../bots/bot-group-peer-requests'
import { readNewestBotActingTurn } from '../../../../../../bots/bot-acting-turn-read'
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
    expect(db.getDispatchContext(task.id)).toBeUndefined()
    const connection = {
      endpoint: 'ws://localhost',
      hostPublicKeyB64: 'cGVlcg==',
      credential: { kind: 'token', deviceToken: 'test-token' }
    } as const
    vi.spyOn(runtime, 'resolveOrchestrationWorkerServer').mockResolvedValue({
      environmentId: 'env_server',
      name: 'server',
      ...pairedOrchestrationPeers(connection.hostPublicKeyB64, connection.credential.deviceToken),
      pairingRevision: 1
    })
    vi.spyOn(runtime, 'ensureOrchestrationFederationRelay').mockImplementation(() => {})
    const remote = vi.spyOn(runtime, 'callOrchestrationWorkerServer').mockResolvedValue({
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
    expect(db.getTask(task.id)?.status).toBe(task.status)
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
    expect(db.getBotGroupWorkerOperation(receipt.dispatchId)).toBe(operationId)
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
  vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)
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

const stopLead = (groups: ReturnType<typeof runtimeBotGroups>, sequence: number) => {
  const room = groups.store.memberOf(COORD)!.group
  groups.store.put({
    ...room,
    members: room.members.map((member) =>
      member.sessionId === COORD ? { ...member, stoppedThroughSequence: sequence } : member
    )
  })
}

it.each([false, true])(
  "continues the room request in Orca's continue turn after a usage limit (woken after it: %s)",
  async (woken) => {
    const { current, groups, owner, roomId, continueId, scope } = await roomTurnThenContinue()
    await writeLeadTurn(current, 'continue-turn', woken ? 'completed' : 'running', continueId)
    if (woken) {
      await writeLeadTurn(current, 'lead-woken', 'running')
    }
    // A worker it starts binds to the room request, and a send to another member is scoped to it.
    expect(await groups.captureLiveOperation(COORD)).toBe(roomId)
    await expect(scope()).resolves.toMatchObject({
      rootRequestId: owner.id,
      operationId: roomId,
      originalHumanInstruction: 'Ask Engineer to implement pretty output'
    })
    stopLead(groups, owner.sequence)
    await expect(scope()).rejects.toThrow(
      'The original group request is stopped or cannot be verified.'
    )
  }
)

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

it("scopes a peer send in a mail turn reading back to Orca's continue to its room request", async () => {
  const { groups, owner, mailId, scope } = await mailTurnAfter(false)
  // A worker report is no request, so the mail turn's acting turn reads back to Orca's continue.
  await expect(scope()).resolves.toMatchObject({
    rootRequestId: owner.id,
    rootSequence: owner.sequence,
    operationId: mailId,
    originalHumanInstruction: 'Ask Engineer to implement pretty output'
  })
  stopLead(groups, owner.sequence)
  await expect(scope()).rejects.toThrow(
    'The original group request is stopped or cannot be verified.'
  )
})

it("still refuses a mail turn's peer send reading back to a send the room never made", async () => {
  const { scope } = await mailTurnAfter(true)
  await expect(scope()).rejects.toThrow(
    'The original group request is stopped or cannot be verified.'
  )
})

/** The lead's room turn for a second owner request, after the turn a peer send was captured in. */
async function nextRoomRequest(
  current: QueuedMessageTestRig,
  groups: ReturnType<typeof runtimeBotGroups>
) {
  const nextId = await current.workingSend({ internal: true, personsMessage: true })
  await current.settleAccepted(nextId, 'next-room-turn')
  await writeLeadTurn(current, 'next-room-turn', 'running', nextId)
  const next = groups.store.append({
    id: 'owner-request-next',
    groupId: 'room',
    author: { kind: 'owner' },
    text: 'Now write the release notes',
    createdAt: 2,
    turns: [leadTurn(nextId)]
  })
  expect(await groups.captureLiveOperation(COORD)).toBe(nextId)
  return next
}

it.each([
  ['continue', 0],
  ['mail', 0],
  ['continue', 40],
  ['mail', 40]
] as const)(
  "keeps a peer send from Orca's %s turn on its own room request after the seat moves on (%i turns later)",
  async (kind, laterTurns) => {
    const mail = kind === 'mail' ? await mailTurnAfter(false) : null
    const opened = mail ?? (await roomTurnThenContinue())
    const { current, groups, owner, continueId, scope, sendingTurn } = opened
    if (kind === 'continue') {
      await writeLeadTurn(current, 'continue-turn', 'running', continueId)
    }
    const operationId = mail?.mailId ?? opened.roomId
    const sending = await sendingTurn()
    expect(sending.rootItemId).toBe(agentJournalSubmissionKey(continueId))
    await writeLeadTurn(
      current,
      kind === 'mail' ? 'mail-turn' : 'continue-turn',
      'completed',
      kind === 'mail' ? operationId : continueId
    )
    for (let turn = 0; turn < laterTurns; turn++) {
      await writeLeadTurn(current, `later-wake-${turn}`, 'completed')
    }
    const next = await nextRoomRequest(current, groups)
    await expect(scope(sending)).resolves.toMatchObject({
      rootRequestId: owner.id,
      rootSequence: owner.sequence,
      operationId,
      originalHumanInstruction: 'Ask Engineer to implement pretty output'
    })
    // Stopping the captured request refuses its send though the later request is still live.
    stopLead(groups, owner.sequence)
    expect(next.sequence).toBeGreaterThan(owner.sequence)
    await expect(scope(sending)).rejects.toThrow(
      'The original group request is stopped or cannot be verified.'
    )
    // A continue whose sending turn is unknown cannot be tied to a request.
    await expect(scope({ rootItemId: sending.rootItemId })).rejects.toThrow(
      'The original group request is stopped or cannot be verified.'
    )
  }
)

it('keeps each room wake on its own operation without making it a personal send', async () => {
  const { current, groups, owner, continueId, scope } = await roomTurnThenContinue()
  await writeLeadTurn(current, 'continue-turn', 'completed', continueId)
  vi.spyOn(groups.runtime.bots, 'enabled').mockReturnValue(true)
  vi.spyOn(groups.runtime.bots, 'list').mockReturnValue([{ ...makeBot(), id: 'lead' }])
  const automationRun = {
    runId: 'daily',
    automation: {
      id: 'a',
      name: 'Daily',
      bot: { botId: 'lead' },
      enabled: true,
      nextRunAt: 0,
      updatedAt: 0,
      dtstart: 0,
      rrule: 'FREQ=DAILY',
      workspaceId: 'folder:f1'
    },
    trigger: 'scheduled' as const,
    instructionsLength: 5
  }
  vi.spyOn(groups.runtime, 'listAutomationRuns').mockReturnValue([
    {
      id: 'daily',
      automationId: 'a',
      title: 'Daily',
      scheduledFor: 0,
      status: 'dispatched',
      trigger: 'scheduled',
      workspaceId: 'folder:f1',
      sessionKind: 'chat',
      chatSessionId: null,
      terminalSessionId: null,
      terminalPaneKey: null,
      terminalPtyId: null,
      outputSnapshot: null,
      precheckResult: null,
      usage: null,
      error: null,
      startedAt: null,
      dispatchedAt: null,
      createdAt: 0
    }
  ])
  for (const kind of ['owner', 'run', 'replay', 'mention'] as const) {
    const id = hostTestOperationId()
    const turn = leadTurn(id)
    const post = groups.store.append(
      {
        id: kind,
        groupId: 'room',
        createdAt: 2,
        turns: [turn],
        text: 'check',
        ...(kind === 'mention'
          ? {
              author: { kind: 'bot' as const, id: 'other', name: 'Engineer' },
              mentioned: true,
              requester: { id: 'other', name: 'Engineer' },
              rootRequestId: owner.id,
              rootSequence: owner.sequence
            }
          : { author: { kind: 'owner' as const }, ...(kind === 'owner' ? {} : { automationRun }) })
      },
      new Map([[id, '']])
    )
    const sent = deliverTurn(groups, post, turn, kind === 'run' ? { automationRun } : undefined)
    const input = () =>
      current.dispatch.mock.calls.find(([call]) => call.clientMessageId === id)?.[0]
    await eventually(() => expect(input()).toBeDefined())
    const words = messageWords(input()!.body)
    if (kind === 'mention') {
      expect(words).toContain('Engineer mentioned you')
      expect(words).toContain(owner.text)
    } else if (kind !== 'owner') {
      expect(words).toContain('automation "Daily"')
    }
    await current.settleAccepted(id, kind)
    expect(await sent).toBeDefined()
    expect((await current.submission(id))?.source?.kind).toBe(kind === 'owner' ? 'user' : undefined)
    await writeLeadTurn(current, kind, 'running', id)
    expect(await groups.captureLiveOperation(COORD)).toBe(id)
    await expect(scope({ rootItemId: agentJournalSubmissionKey(id) })).resolves.toMatchObject({
      rootRequestId: kind === 'mention' ? owner.id : post.id,
      operationId: id
    })
    await writeLeadTurn(current, kind, 'completed', id)
  }
  const id = hostTestOperationId()
  await current.journal().appendItem(
    { provider: 'orca', clientMessageId: 'failed-run' },
    {
      kind: 'automation-run-not-started',
      run: { ...automationRun, runId: 'failed' },
      text: 'check',
      at: HOST_TEST_NOW,
      actsFor: [],
      error: 'offline'
    },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  const retry = sendRunAgain(
    {
      host: current.host,
      claim: () => true,
      send: (text, fields) =>
        deliver(current.host, current.host, 'lead', COORD, text, undefined, {
          ...fields,
          messageId: id
        })
    },
    { botId: 'lead', sessionId: COORD, runId: 'failed' }
  )
  await eventually(async () => expect((await current.submission(id))?.handedOverAt).toBeDefined())
  await current.settleAccepted(id, 'retry')
  await retry
  await writeLeadTurn(current, 'retry', 'running', id)
  expect(await groups.captureLiveOperation(COORD)).toBeNull()
  await expect(scope()).rejects.toThrow('cannot be verified')
})
