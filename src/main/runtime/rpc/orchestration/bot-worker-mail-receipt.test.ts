import { afterEach, expect, it, vi } from 'vitest'
import { formatOrcaSessionAddress } from '../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../shared/orchestration/orchestration-runtime-capabilities'
import { WorkerMailReceiptSchema } from '../../../../shared/native-chat/transcript/events/worker-mail-receipt'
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
  const worker = (creator: typeof SESSION, handle: string, taskSpec = 'Review the parser') => {
    const started = db.createStartingWorkerDispatch({
      taskSpec,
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
    call('subject-only', 'orchestration.send', {
      to: `dispatch:${own}`,
      subject: 'Long subject '.repeat(40)
    })
  ).resolves.toMatchObject({ ok: true })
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
  const remoteRunResult = {
    message: {
      id: 'msg_remote_run',
      to_handle: 'run:remote-nested',
      type: 'status',
      subject: 'Remote nested',
      body: 'Check the nested run.'
    }
  }
  vi.mocked(runtime.callOrchestrationWorkerServer)
    .mockResolvedValueOnce(remoteRunResult)
    .mockResolvedValueOnce({
      ...remoteRunResult,
      mutation: { requestId: 'remote-run-send', replayed: true }
    })
  const remoteRun = {
    to: 'dispatch:ctx_remote',
    subject: 'Remote nested',
    body: 'Check the nested run.'
  }
  await expect(call('remote-run-send', 'orchestration.send', remoteRun)).resolves.toMatchObject({
    ok: true
  })
  await expect(call('remote-run-send', 'orchestration.send', remoteRun)).resolves.toMatchObject({
    ok: true,
    result: { mutation: { replayed: true } }
  })

  const retry = { ...send, subject: 'Retry', body: 'Keep the receipt.' }
  const unavailable = vi
    .spyOn(chat.host, 'appendAgentStart')
    .mockRejectedValueOnce(new Error('offline'))
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
  await expect(call('retry-send', 'orchestration.send', retry)).resolves.toMatchObject({ ok: true })
  unavailable.mockRestore()
  warning.mockRestore()
  const captureFailure = vi
    .spyOn(chat.host, 'captureAgentStartDestination')
    .mockRejectedValueOnce(new Error('epoch unavailable'))
  await expect(call('retry-send', 'orchestration.send', retry)).resolves.toMatchObject({ ok: true })
  captureFailure.mockRestore()
  const captureThrow = vi
    .spyOn(chat.host, 'captureAgentStartDestination')
    .mockImplementationOnce(() => {
      throw new Error('conversation unavailable')
    })
  await expect(call('retry-send', 'orchestration.send', retry)).resolves.toMatchObject({ ok: true })
  captureThrow.mockRestore()

  const paneA = 'tab_a:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const paneB = 'tab_b:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  vi.mocked(runtime.getTerminalPaneKey).mockImplementation((handle) =>
    handle === 'term_run_a' ? paneA : handle === 'term_run_b' ? paneB : null
  )
  worker(SESSION, 'term_run_a', 'Original coordinator')
  worker(OTHER, 'term_run_b', 'Other coordinator')
  const nested = db.createRun({
    objective: 'Coordinate a nested run',
    coordinatorHandle: 'term_run_a',
    coordinatorPaneKey: paneA
  })
  const runSend = { to: `run:${nested.id}`, subject: 'Run mail', body: 'Continue the review.' }
  const failingRunAppend = vi
    .spyOn(chat.host, 'appendAgentStart')
    .mockRejectedValueOnce(new Error('offline'))
  const runWarning = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const firstRunSend = await call('run-retry', 'orchestration.send', runSend)
  expect(firstRunSend).toMatchObject({ ok: true })
  expect(JSON.stringify(firstRunSend)).not.toContain('__orcaWorkerMail')
  failingRunAppend.mockRestore()
  runWarning.mockRestore()
  db.db
    .prepare('UPDATE runs SET coordinator_handle = ?, coordinator_pane_key = ? WHERE id = ?')
    .run('term_run_b', paneB, nested.id)
  const runReplay = await call('run-retry', 'orchestration.send', runSend)
  expect(runReplay).toMatchObject({ ok: true, result: { mutation: { replayed: true } } })
  expect(JSON.stringify(runReplay)).not.toContain('__orcaWorkerMail')
  const shown = await call('run-show', 'orchestration.requestShow', { request: 'run-retry' })
  expect(JSON.stringify(shown)).not.toContain('__orcaWorkerMail')

  db.db
    .prepare('UPDATE runs SET coordinator_handle = ?, coordinator_pane_key = ? WHERE id = ?')
    .run('term_run_a', paneA, nested.id)
  const groupRetry = { to: '@all', subject: 'Group retry', body: 'Keep the recipients.' }
  const failingGroupAppend = vi
    .spyOn(chat.host, 'appendAgentStart')
    .mockRejectedValueOnce(new Error('offline'))
  const groupWarning = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const firstGroup = await call('group-retry', 'orchestration.send', groupRetry)
  expect(firstGroup).toMatchObject({ ok: true })
  expect(JSON.stringify(firstGroup)).not.toContain('__orcaWorkerMail')
  failingGroupAppend.mockRestore()
  groupWarning.mockRestore()
  db.db
    .prepare('UPDATE runs SET coordinator_handle = ?, coordinator_pane_key = ? WHERE id = ?')
    .run('term_run_b', paneB, nested.id)
  const groupReplay = await call('group-retry', 'orchestration.send', groupRetry)
  expect(groupReplay).toMatchObject({ ok: true, result: { mutation: { replayed: true } } })
  expect(JSON.stringify(groupReplay)).not.toContain('__orcaWorkerMail')
  const groupShown = await call('group-show', 'orchestration.requestShow', {
    request: 'group-retry'
  })
  expect(JSON.stringify(groupShown)).not.toContain('__orcaWorkerMail')

  const paneNew = 'tab_new:cccccccc-cccc-4ccc-8ccc-cccccccccccc'
  vi.mocked(runtime.getTerminalPaneKey).mockImplementation((handle) =>
    handle === 'term_run_a'
      ? paneA
      : handle === 'term_run_b'
        ? paneB
        : handle === 'term_new'
          ? paneNew
          : null
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: group routing reads only handles and workspace IDs.
  const terminals = {
    terminals: [
      { handle: 'term_own', worktreeId: 'worker' },
      { handle: 'term_new', worktreeId: 'worker' }
    ]
  } as unknown as Awaited<ReturnType<typeof runtime.listTerminals>>
  vi.spyOn(runtime, 'listTerminals').mockResolvedValue(terminals)
  const worktreeSend = {
    to: '@worktree:worker',
    subject: 'Workspace mail',
    body: 'Keep the original audience.'
  }
  await expect(call('worktree-retry', 'orchestration.send', worktreeSend)).resolves.toMatchObject({
    ok: true,
    result: { recipients: 2 }
  })
  worker(SESSION, 'term_new', 'Later worker')
  await expect(call('worktree-retry', 'orchestration.send', worktreeSend)).resolves.toMatchObject({
    ok: true,
    result: { mutation: { replayed: true } }
  })

  await chat.restartHostProcess()
  setStructuredAgentSessionHost(chat.host)
  const journal = await readTestHostJournal(chat.host, SESSION)
  const cards = journal.items.flatMap((item) => {
    if (item.body.kind !== 'status' || !('workerMailReceipt' in item.body)) {
      return []
    }
    const card = WorkerMailReceiptSchema.safeParse(item.body.workerMailReceipt)
    return card.success ? [card.data] : []
  })
  const groupCards = cards.filter((card) => card.subject === 'Group retry')
  expect(groupCards.map((card) => card.recipient).sort()).toEqual([
    'Original coordinator',
    'Review the parser',
    'Review the parser'
  ])
  expect(groupCards.every((card) => card.body === 'Keep the recipients.')).toBe(true)
  expect(cards.filter((card) => card.subject === 'Workspace mail')).toEqual([
    {
      recipient: 'Review the parser',
      type: 'status',
      subject: 'Workspace mail',
      body: 'Keep the original audience.'
    }
  ])
  expect(cards.filter((card) => !['Group retry', 'Workspace mail'].includes(card.subject))).toEqual(
    [
      {
        recipient: 'Review the parser',
        type: 'status',
        subject: 'Next',
        body: 'Proceed with the fix.'
      },
      {
        recipient: 'Review the parser',
        type: 'status',
        subject: 'Long subject '.repeat(40).slice(0, 300),
        body: '',
        truncated: true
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
        recipient: 'Remote review',
        type: 'status',
        subject: 'Remote nested',
        body: 'Check the nested run.'
      },
      {
        recipient: 'Review the parser',
        type: 'status',
        subject: 'Retry',
        body: 'Keep the receipt.'
      },
      {
        recipient: 'Original coordinator',
        type: 'status',
        subject: 'Run mail',
        body: 'Continue the review.'
      }
    ]
  )
})

it('keeps a replay bound to the original chat epoch', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const first = { sessionId: SESSION, epoch: 'old', contextId: 'before-clear' }
    const cleared = { sessionId: SESSION, epoch: 'new', contextId: 'after-clear' }
    expect(workerMailDestination(db, SESSION, 'request-1', first, false)).toEqual(first)
    expect(workerMailDestination(db, SESSION, 'request-1', cleared, true)).toEqual(first)
    expect(workerMailDestination(db, SESSION, 'request-1', null, true)).toEqual(first)
    expect(workerMailDestination(db, SESSION, 'unknown-request', null, false)).toBeNull()
    expect(workerMailDestination(db, SESSION, 'unknown-request', cleared, true)).toBeNull()
  } finally {
    db.close()
  }
})
