import { join } from 'node:path'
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

const SESSION = testOrcaSessionId('11111111-1111-4111-8111-111111111111')
const ADDRESS = formatOrcaSessionAddress(SESSION)
const PANE_A = 'tab_a:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const PANE_B = 'tab_b:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const harness = createOrchestrationRpcHarness()
let rig: QueuedMessageTestRig | undefined

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  harness.cleanup()
  await rig?.dispose()
  vi.restoreAllMocks()
})

it('keeps a nested-run reply bound to its accepted worker across replay and restart', async () => {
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
  const setup = harness.setup(false, null, join(chat.root, 'orchestration.db'))
  let db = setup.db
  const { runtime } = setup
  vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue()
  vi.spyOn(runtime.bots, 'list').mockReturnValue([
    makeTestBot({ folderWorkspaceId: 'bot-home', chatSessionId: SESSION })
  ])
  vi.spyOn(runtime.bots, 'enabled').mockReturnValue(true)
  vi.spyOn(runtime, 'notifyMessageArrived').mockImplementation(() => {})
  vi.mocked(runtime.getTerminalPaneKey).mockImplementation((handle) =>
    handle === 'term_worker_a' ? PANE_A : handle === 'term_worker_b' ? PANE_B : null
  )
  const dispatcher = new RpcDispatcher({ runtime, methods: ORCHESTRATION_METHODS })
  const parent = db.createRun({
    objective: 'Review',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: SESSION
  })
  const worker = (handle: string, paneKey: string, taskSpec: string) => {
    const started = db.createStartingWorkerDispatch({
      taskSpec,
      taskRunId: parent.id,
      creator: { kind: 'session', orcaSessionId: SESSION },
      maxDepth: 3,
      startOptions: {}
    })
    db.prepareStartingWorkerAuthority({
      dispatchId: started.dispatch.id,
      handle,
      paneKey,
      processIncarnation: `runtime_test:${handle}:1`,
      worktreeId: 'worker',
      setupState: 'not_applicable',
      effects: []
    })
    db.markWorkerDispatchReady(started.dispatch.id)
    return started.dispatch.id
  }
  const originalWorker = worker('term_worker_a', PANE_A, 'Original worker')
  worker('term_worker_b', PANE_B, 'Later coordinator')
  const nested = db.createRun({
    objective: 'Nested work',
    coordinatorHandle: 'term_worker_a',
    coordinatorPaneKey: PANE_A
  })
  const status = (subject: string) =>
    db.insertMessage({
      from: 'term_worker_a',
      to: ADDRESS,
      subject,
      body: 'Worker update',
      type: 'status',
      runId: parent.id,
      senderDispatchId: originalWorker
    })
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
  const cards = async () => {
    const journal = await readTestHostJournal(chat.host, SESSION)
    return journal.items.flatMap((item) => {
      if (item.body.kind !== 'status' || !('workerMailReceipt' in item.body)) {
        return []
      }
      const card = WorkerMailReceiptSchema.safeParse(item.body.workerMailReceipt)
      return card.success ? [card.data] : []
    })
  }

  const first = status('First status')
  const firstReply = await call('first-reply', 'orchestration.reply', {
    id: first.id,
    body: 'Continue.'
  })
  expect(firstReply).toMatchObject({
    ok: true,
    result: { message: { to_handle: `run:${nested.id}` } }
  })
  expect(JSON.stringify(firstReply)).not.toContain('__orcaWorkerMail')
  expect(await cards()).toEqual([
    { recipient: 'Original worker', type: 'reply', subject: 'Re: First status', body: 'Continue.' }
  ])

  const second = status('Second status')
  const unavailable = vi
    .spyOn(chat.host, 'appendAgentStart')
    .mockRejectedValueOnce(new Error('offline'))
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const replyParams = { id: second.id, body: 'Keep going.' }
  const accepted = await call('retry-reply', 'orchestration.reply', replyParams)
  expect(accepted).toMatchObject({
    ok: true,
    result: { message: { to_handle: `run:${nested.id}` } }
  })
  expect(JSON.stringify(accepted)).not.toContain('__orcaWorkerMail')
  unavailable.mockRestore()
  warning.mockRestore()
  db.db
    .prepare('UPDATE runs SET coordinator_handle = ?, coordinator_pane_key = ? WHERE id = ?')
    .run('term_worker_b', PANE_B, nested.id)
  await chat.restartHostProcess()
  db = harness.reopenDatabase()
  setStructuredAgentSessionHost(chat.host)
  const replayed = await call('retry-reply', 'orchestration.reply', replyParams)
  expect(replayed).toMatchObject({ ok: true, result: { mutation: { replayed: true } } })
  expect(JSON.stringify(replayed)).not.toContain('__orcaWorkerMail')
  const shown = await call('show-reply', 'orchestration.requestShow', { request: 'retry-reply' })
  expect(JSON.stringify(shown)).not.toContain('__orcaWorkerMail')
  expect(await cards()).toEqual([
    { recipient: 'Original worker', type: 'reply', subject: 'Re: First status', body: 'Continue.' },
    {
      recipient: 'Original worker',
      type: 'reply',
      subject: 'Re: Second status',
      body: 'Keep going.'
    }
  ])
})
