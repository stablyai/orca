import { afterEach, expect, it, vi } from 'vitest'
import { formatOrcaSessionAddress } from '../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../shared/orchestration/orchestration-runtime-capabilities'
import { makeTestBot } from '../../../bots/bot.test-fixture'
import { readTestHostJournal } from '../../../native-chat/agent-session-journal/journal-observation.test-support'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { ORCHESTRATION_METHODS } from '../methods/orchestration/orchestration'
import { createOrchestrationRpcHarness } from '../methods/orchestration/rpc-test-harness'
import { RpcDispatcher } from '../dispatcher'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { workerMailDestination } from './bot-worker-mail-destination'
import { openRemoteRunLink } from '../../orchestration/db/remote-owned/remote-run-links'
import { adoptRemoteAttempt } from '../../orchestration/db/remote-owned/remote-placements'

const SESSION = testOrcaSessionId('11111111-1111-4111-8111-111111111111')
const OTHER = testOrcaSessionId('22222222-2222-4222-8222-222222222222')
const SIDE = testOrcaSessionId('33333333-3333-4333-8333-333333333333')
const ADDRESS = formatOrcaSessionAddress(SESSION)
const harness = createOrchestrationRpcHarness()
let rig: QueuedMessageTestRig | undefined

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  harness.cleanup()
  vi.restoreAllMocks()
})

it('records only accepted mail to this bot’s worker, once across replay and restart', async () => {
  const chat = (rig = await createQueuedMessageTestRig({
    sessionId: SESSION,
    location: {
      executionHostId: 'local',
      workspaceId: 'folder:bot-home',
      workspaceKind: 'folder',
      wslDistro: null
    }
  }))
  setStructuredAgentSessionHost(chat.host)
  const { db, runtime } = harness.setup(false)
  vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue()
  vi.spyOn(runtime.bots, 'list').mockReturnValue([
    makeTestBot({ folderWorkspaceId: 'bot-home', chatSessionId: SESSION })
  ])
  vi.spyOn(runtime.bots, 'enabled').mockReturnValue(true)
  vi.spyOn(runtime, 'hasMessageWaiterFor').mockReturnValue(true)
  vi.spyOn(runtime, 'notifyMessageArrived').mockImplementation(() => {})
  const conversation = chat.host.deps.store.getConversation.bind(chat.host.deps.store)
  vi.spyOn(chat.host.deps.store, 'getConversation').mockImplementation((id) =>
    conversation(id === OTHER || id === SIDE ? SESSION : id)
  )
  db.recordBotConversationActsFor(OTHER, {
    actsFor: [
      { kind: 'person', source: 'orca', userId: 'teammate', workspaceId: null, role: 'member' }
    ]
  })
  db.recordBotConversationActsFor(SIDE, { actsFor: [{ kind: 'owner' }] })
  const dispatcher = new RpcDispatcher({ runtime, methods: ORCHESTRATION_METHODS })
  const run = db.createRun({
    objective: 'Review',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: SESSION
  })
  const worker = (creator: typeof SESSION, handle: string) => {
    const started = db.createStartingWorkerDispatch({
      taskSpec: 'Review the parser',
      taskRunId: run.id,
      creator: { kind: 'session', orcaSessionId: creator },
      maxDepth: 3,
      startOptions: {}
    })
    db.prepareStartingWorkerAuthority({
      dispatchId: started.dispatch.id,
      handle,
      paneKey: null,
      processIncarnation: null,
      worktreeId: 'worker',
      setupState: 'not_applicable',
      effects: []
    })
    db.markWorkerDispatchReady(started.dispatch.id)
    return started.dispatch.id
  }
  const own = worker(SESSION, 'term_own')
  const foreign = worker(OTHER, 'term_foreign')
  const side = worker(SIDE, 'term_side')
  const call = (id: string, method: string, params: Record<string, unknown>) =>
    dispatcher.dispatch({
      id,
      authToken: 'test-token',
      method,
      params: { from: ADDRESS, ...params },
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      orchestrationRequestId: id,
      orchestrationCompatibilityEvidence: { agentSessionId: SESSION }
    })

  const send = { to: `dispatch:${own}`, subject: 'Next', body: 'Proceed with the fix.' }
  await expect(call('own-send', 'orchestration.send', send)).resolves.toMatchObject({ ok: true })
  await expect(call('own-send', 'orchestration.send', send)).resolves.toMatchObject({ ok: true })
  await expect(
    call('foreign-send', 'orchestration.send', {
      ...send,
      to: `dispatch:${foreign}`,
      body: 'Private foreign work.'
    })
  ).resolves.toMatchObject({ ok: true })
  await expect(
    call('side-send', 'orchestration.send', {
      ...send,
      to: `dispatch:${side}`,
      body: 'Continue the side chat work.'
    })
  ).resolves.toMatchObject({ ok: true })
  await expect(
    call('bad-send', 'orchestration.send', { ...send, to: 'dispatch:missing' })
  ).resolves.toMatchObject({ ok: false })
  const foreignQuestion = db.createQuestion({
    runId: run.id,
    dispatchId: foreign,
    askerHandle: 'term_foreign',
    question: 'Other worker question?'
  })
  await expect(
    call('foreign-reply', 'orchestration.reply', {
      id: foreignQuestion.message.id,
      body: 'Private foreign answer.'
    })
  ).resolves.toMatchObject({ ok: true })
  await expect(
    call('group-send', 'orchestration.send', {
      to: '@all',
      subject: 'Group',
      body: 'Continue the review.'
    })
  ).resolves.toMatchObject({ ok: true, result: { recipients: 3 } })
  const question = db.createQuestion({
    runId: run.id,
    dispatchId: own,
    askerHandle: 'term_own',
    question: 'May I proceed?'
  })
  await expect(
    call('own-reply', 'orchestration.reply', {
      id: question.message.id,
      body: 'Yes, use the existing branch.'
    })
  ).resolves.toMatchObject({ ok: true })

  const server = {
    environmentId: 'env_peer',
    name: 'LinuxBox',
    peerFingerprint: 'peer',
    homePeerFingerprint: 'home',
    pairingRevision: 1
  }
  const link = openRemoteRunLink(db, run.id, server)
  const remoteTask = db.createTask({ runId: run.id, spec: 'Remote review' })
  adoptRemoteAttempt(db, link, {
    taskId: remoteTask.id,
    dispatchId: 'ctx_remote',
    worktreeId: 'remote-worktree'
  })
  db.db
    .prepare(
      'UPDATE remote_dispatches SET creator_orca_session_id = ?, asker_proven = 1 WHERE dispatch_id = ?'
    )
    .run(SESSION, 'ctx_remote')
  vi.spyOn(runtime, 'resolveOrchestrationWorkerServer').mockResolvedValue(server)
  vi.spyOn(runtime, 'callOrchestrationWorkerServer').mockResolvedValue({
    message: {
      id: 'msg_remote',
      to_handle: 'dispatch:ctx_remote',
      type: 'status',
      subject: 'Remote',
      body: 'Check the server.'
    }
  })
  await expect(
    call('remote-send', 'orchestration.send', {
      to: 'dispatch:ctx_remote',
      subject: 'Remote',
      body: 'Check the server.'
    })
  ).resolves.toMatchObject({ ok: true })

  const retry = { ...send, subject: 'Retry', body: 'Keep the receipt.' }
  const unavailable = vi
    .spyOn(chat.host, 'appendAgentStart')
    .mockRejectedValueOnce(new Error('offline'))
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
  await expect(call('retry-send', 'orchestration.send', retry)).resolves.toMatchObject({ ok: true })
  unavailable.mockRestore()
  warning.mockRestore()
  await expect(call('retry-send', 'orchestration.send', retry)).resolves.toMatchObject({ ok: true })

  await chat.restartHostProcess()
  setStructuredAgentSessionHost(chat.host)
  const journal = await readTestHostJournal(chat.host, SESSION)
  const cards = journal.items.flatMap((item) =>
    item.body.kind === 'status' && 'workerMailReceipt' in item.body
      ? [item.body.workerMailReceipt]
      : []
  )
  expect(cards).toEqual([
    {
      recipient: 'Review the parser',
      type: 'status',
      subject: 'Next',
      body: 'Proceed with the fix.'
    },
    {
      recipient: 'Review the parser',
      type: 'status',
      subject: 'Next',
      body: 'Continue the side chat work.'
    },
    {
      recipient: 'Review the parser',
      type: 'status',
      subject: 'Group',
      body: 'Continue the review.'
    },
    {
      recipient: 'Review the parser',
      type: 'status',
      subject: 'Group',
      body: 'Continue the review.'
    },
    {
      recipient: 'Review the parser',
      type: 'reply',
      subject: 'Re: Question',
      body: 'Yes, use the existing branch.'
    },
    {
      recipient: 'Remote review',
      type: 'status',
      subject: 'Remote',
      body: 'Check the server.'
    },
    {
      recipient: 'Review the parser',
      type: 'status',
      subject: 'Retry',
      body: 'Keep the receipt.'
    }
  ])
})

it('keeps a replay bound to the original chat epoch', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const first = { sessionId: SESSION, epoch: 'old', contextId: 'before-clear' }
    const cleared = { sessionId: SESSION, epoch: 'new', contextId: 'after-clear' }
    expect(workerMailDestination(db, SESSION, 'request-1', first, false)).toEqual(first)
    expect(workerMailDestination(db, SESSION, 'request-1', cleared, true)).toEqual(first)
    expect(workerMailDestination(db, SESSION, 'unknown-request', cleared, true)).toBeNull()
  } finally {
    db.close()
  }
})
