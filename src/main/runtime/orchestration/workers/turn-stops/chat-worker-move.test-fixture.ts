import { StructuredMailSettledState } from '../../mailbox/structured-mail/structured-mail-settled-state'
import { join } from 'node:path'
import { afterEach, vi, type Mock } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerIdentities,
  structuredWorkerProcessIncarnation
} from '../../terminal-authority/structured-sessions/structured-worker-identity'
import {
  ask,
  busy,
  rig,
  setup
} from '../../../../native-chat/agent-session-wire/host/structured-agent-session-manual-account-move.test-fixture'
import {
  HOST_TEST_SESSION as id,
  hostTestOperationId,
  HOST_TEST_LOCATION
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import type {
  AccountMove,
  WorkerMove
} from '../../../../native-chat/agent-session-wire/host/structured-agent-session-account-move-transition'
import { QUEUED_RIG_CALLER } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { ChatWorkerMoves } from './chat-worker-move'
import { escalateChatWorkerError } from './chat-worker-error-escalation'
import { reportChatWorkerProviderDeath } from './chat-worker-provider-death'
import { observeChatWorkerWorking } from './chat-worker-turn-stops'

const handle = mintStructuredWorkerHandle()
let database: OrchestrationDb | undefined
afterEach(() => {
  structuredWorkerIdentities.forget(handle)
  if (!database?.isClosed) {
    database?.close()
  }
  database = undefined
})

export async function worker({
  resting = false,
  prompt = false,
  durable = false,
  waiting = false,
  paired = false
} = {}) {
  const snapshot = resting ? await setup() : await busy(waiting)
  if (prompt) {
    await ask('question', (await snapshot()).turn!.itemId)
  }
  const input = await snapshot()
  const db = new OrchestrationDb(durable ? join(rig.root, 'worker.db') : ':memory:')
  database = db
  const run = db.runs.createRun({
    objective: 'collect a report',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: 'tab_coordinator:11111111-1111-4111-8111-111111111111'
  })
  const task = db.tasks.createTask({ spec: 'inspect a file', runId: run.id })
  const dispatch = paired
    ? { id: 'remote' }
    : db.workerStarts.createStartingWorkerDispatch({
        creator: { kind: 'system' },
        maxDepth: 10,
        taskId: task.id,
        startOptions: {}
      }).dispatch
  const identity = structuredWorkerIdentities.register({
    handle,
    sessionId: id,
    agent: 'codex',
    paneKey: mintStructuredWorkerPaneKey(id),
    processIncarnation: structuredWorkerProcessIncarnation(id),
    hostScope: { kind: 'local', hostId: 'local' },
    worktreeId: HOST_TEST_LOCATION.workspaceId
  })
  const authority = {
    dispatchId: dispatch.id,
    paneKey: identity.paneKey,
    processIncarnation: identity.processIncarnation,
    worktreeId: identity.worktreeId,
    effects: [],
    setupState: 'not_applicable' as const
  }
  if (paired) {
    db.remoteAttachments.createRemoteDispatchAttachment({
      dispatchId: dispatch.id,
      taskId: task.id,
      homePeerFingerprint: 'p',
      protocolVersion: 99,
      runtimeEpoch: 'e1',
      mutationReceipt: {
        callerFingerprint: 'p',
        requestId: 'r1',
        method: 'attach',
        payloadHash: 'h'
      }
    })
    db.remoteAuthority.prepareRemoteAttachmentAuthority({ ...authority, terminalHandle: handle })
    db.remoteAttachments.recordRemoteAttachmentStage({
      dispatchId: dispatch.id,
      stage: 'ready',
      state: 'ready'
    })
  } else {
    db.workerAuthority.prepareStartingWorkerAuthority({
      ...authority,
      handle,
      hostScope: JSON.stringify(identity.hostScope),
      terminalOwnership: 'created'
    })
    db.workerDispatches.markWorkerDispatchReady(dispatch.id)
  }
  const deps = { getDb: () => db, notify: () => {}, isWaitingForMail: () => false }
  observeChatWorkerWorking(id, deps)
  const edges = new StructuredMailSettledState()
  edges.statusChanged(id, 'working', input.record.lease.runtimeFence)
  rig.host.deps.onSessionStatusChanged = ({ sessionId, status }) => {
    const fence = rig.store.getConversation(sessionId)?.currentFence ?? null
    if (edges.statusChanged(sessionId, status, fence) && status === 'working') {
      observeChatWorkerWorking(sessionId, deps)
    }
  }
  const moves = new ChatWorkerMoves()
  const bot: Mock = vi.fn()
  const escalations: Promise<void>[] = []
  rig.host.deps.onRequestFailure = (failure) =>
    moves.forward(
      failure,
      (request) => escalations.push(escalateChatWorkerError(request, deps)),
      bot
    )
  rig.host.deps.onIdleProviderDeath = (death) => reportChatWorkerProviderDeath(death, deps)
  let guard: WorkerMove | null
  input.hasActiveWorkerDispatch = () => true
  input.beginChatWorkerMove = (move: AccountMove) => {
    guard = moves.begin(move, deps)
    return guard
  }
  const cancel = () => {
    const fields = prompt
      ? { prompt: { itemId: input.turn!.promptIds[0], expectedRevision: 1 } }
      : { turnId: 'work' }
    return rig.host.mutations.cancel(QUEUED_RIG_CALLER, {
      ...fields,
      envelope: rig.envelope(fields, 'agentSession.cancel', hostTestOperationId())
    })
  }
  const relay = () =>
    db.relayReports.listFederationRelay({
      dispatchId: dispatch.id,
      direction: 'to_home',
      afterSequence: 0
    })
  const mail = () => db.runDeliveries.getUnreadRunMailbox(run.id, 20, ['escalation'])
  const reassign = () =>
    db.db
      .prepare('UPDATE dispatch_contexts SET assignee_handle = ? WHERE id = ?')
      .run(mintStructuredWorkerHandle(), dispatch.id)
  return {
    input,
    snapshot,
    handle,
    db,
    dispatch,
    cancel,
    relay,
    mail,
    bot,
    escalations,
    deps,
    reassign,
    guard: () => guard!
  }
}
