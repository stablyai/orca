import { afterEach, expect, it, vi } from 'vitest'
import { join } from 'node:path'
import { formatOrcaSessionAddress } from '../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import {
  ORCHESTRATION_CONTRACT_VERSION,
  ORCHESTRATION_PEER_MAIL_RUNTIME_CAPABILITY
} from '../../../../shared/orchestration/orchestration-runtime-capabilities'
import { agentHookServer } from '../../../agent-hooks/server/agent-hook-server'
import { makeTestBot } from '../../../bots/bot.test-fixture'
import { readTestHostJournal } from '../../../native-chat/agent-session-journal/journal-observation.test-support'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  adoptRemoteAttempt,
  reserveRemotePlacement
} from '../../orchestration/db/remote-owned/remote-placements'
import { markRemoteAskerProven } from '../../orchestration/db/remote-owned/remote-dispatch-records'
import { openRemoteRunLink } from '../../orchestration/db/remote-owned/remote-run-links'
import { recordMessageSenderDispatch } from '../../orchestration/db/messages/message-sender-dispatch'
import { ORCHESTRATION_METHODS } from '../methods/orchestration/orchestration'
import { createOrchestrationRpcHarness } from '../methods/orchestration/rpc-test-harness'
import { RpcDispatcher } from '../dispatcher'

const SESSION = testOrcaSessionId('11111111-1111-4111-8111-111111111111')
const OTHER = testOrcaSessionId('22222222-2222-4222-8222-222222222222')
const WORKER = testOrcaSessionId('33333333-3333-4333-8333-333333333333')
const ADDRESS = formatOrcaSessionAddress(SESSION)
const PANE = 'tab_worker:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const OTHER_PANE = 'tab_worker:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const homeHarness = createOrchestrationRpcHarness()
const peerHarness = createOrchestrationRpcHarness()
let rig: QueuedMessageTestRig | undefined

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  homeHarness.cleanup()
  peerHarness.cleanup()
  await rig?.dispose()
  vi.restoreAllMocks()
})

it('records only paired worker mail and recovers its receipt on replay', async () => {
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
  const home = homeHarness.setup(false, null, join(chat.root, 'orchestration.db'))
  const peer = peerHarness.setup(false, null, join(chat.root, 'peer.db'))
  const peerDispatcher = new RpcDispatcher({
    runtime: peer.runtime,
    methods: ORCHESTRATION_METHODS
  })
  const server = {
    environmentId: 'env_peer',
    name: 'Build Box',
    peerFingerprint: 'peer',
    homePeerFingerprint: 'home',
    pairingRevision: 1
  }
  vi.spyOn(home.runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue()
  vi.spyOn(home.runtime.bots, 'list').mockReturnValue([
    makeTestBot({ folderWorkspaceId: 'bot-home', chatSessionId: SESSION })
  ])
  vi.spyOn(home.runtime.bots, 'enabled').mockReturnValue(true)
  const resolveServer = vi
    .spyOn(home.runtime, 'resolveOrchestrationWorkerServer')
    .mockResolvedValue(server)
  vi.spyOn(home.runtime, 'ensureOrchestrationPeerMailRelay').mockImplementation(() => {})
  vi.spyOn(peer.runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue()
  vi.spyOn(peer.runtime, 'hasMessageWaiterFor').mockReturnValue(true)
  vi.spyOn(peer.runtime, 'notifyMessageArrived').mockImplementation(() => {})
  vi.spyOn(agentHookServer, 'terminalAgentPlaces').mockResolvedValue(null)
  vi.mocked(peer.runtime.getTerminalPaneKey).mockImplementation((handle) =>
    handle === 'term_own' ? PANE : handle === 'term_other' ? OTHER_PANE : null
  )
  vi.mocked(peer.runtime.getLiveTerminalPaneKey).mockImplementation((handle) =>
    handle === 'term_own' ? PANE : handle === 'term_other' ? OTHER_PANE : null
  )
  let oldPeer = false
  let firstPeerDelivery: unknown
  vi.spyOn(home.runtime, 'callOrchestrationWorkerServer').mockImplementation(
    async (_environment, method, params) => {
      if (method === 'status.get') {
        return { capabilities: [ORCHESTRATION_PEER_MAIL_RUNTIME_CAPABILITY] }
      }
      firstPeerDelivery ??= params
      const result = await peerDispatcher.dispatch(
        {
          id: method,
          authToken: 'peer',
          method,
          params,
          orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION
        },
        {
          clientKind: 'runtime',
          pairedDeviceId: 'home-device',
          authenticatedCallerFingerprint: 'home'
        }
      )
      if (!result.ok) {
        throw new Error(result.error.message)
      }
      if (
        oldPeer &&
        result.result &&
        typeof result.result === 'object' &&
        'message' in result.result
      ) {
        return { message: result.result.message }
      }
      return result.result
    }
  )
  const homeDispatcher = new RpcDispatcher({
    runtime: home.runtime,
    methods: ORCHESTRATION_METHODS
  })
  const run = home.db.createRun({
    objective: 'Review',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: SESSION
  })
  const link = openRemoteRunLink(home.db, run.id, server)
  const peerRun = peer.db.admitPeerRun({
    peerFingerprint: 'home',
    peerRun: { runId: run.id, conversationId: link.conversation_id, label: 'Home' }
  })
  const worker = (creator: typeof SESSION, handle: string, title: string) => {
    const task = peer.db.createTask({ runId: peerRun.run_id, spec: title })
    const reserved = reserveRemotePlacement(home.db, {
      link,
      taskId: task.id,
      requestKey: `start:${task.id}`,
      create: { spec: title },
      creator: { kind: 'session', orcaSessionId: creator }
    })
    const { dispatch } = peer.db.createStartingWorkerDispatch({
      taskId: task.id,
      creator: { kind: 'system' },
      maxDepth: 3,
      startOptions: {}
    })
    const terminal = handle.startsWith('term_')
    peer.db.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      handle,
      paneKey: terminal ? (handle === 'term_own' ? PANE : OTHER_PANE) : null,
      processIncarnation: terminal ? `runtime_test:${handle}:1` : null,
      worktreeId: 'worker',
      effects: [],
      setupState: 'not_applicable'
    })
    peer.db.markWorkerDispatchReady(dispatch.id)
    adoptRemoteAttempt(home.db, link, {
      taskId: task.id,
      dispatchId: dispatch.id,
      worktreeId: 'worker'
    })
    markRemoteAskerProven(home.db, dispatch.id, reserved.placement)
    return dispatch.id
  }
  const own = worker(SESSION, 'term_own', 'Terminal worker')
  const sessionWorker = worker(SESSION, formatOrcaSessionAddress(WORKER), 'Chat worker')
  const other = worker(OTHER, 'term_other', 'Other worker')
  const call = (id: string, method: string, params: Record<string, unknown>) =>
    homeDispatcher.dispatch({
      id,
      authToken: 'test-token',
      method,
      params: { from: ADDRESS, ...params },
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      orchestrationRequestId: id,
      orchestrationCompatibilityEvidence: { agentSessionId: SESSION }
    })
  const first = { on: 'Build Box', to: 'term_own', subject: 'Next', body: 'Continue.' }
  const unavailable = vi
    .spyOn(chat.host, 'appendAgentStart')
    .mockRejectedValueOnce(new Error('offline'))
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const sent = await call('send-1', 'orchestration.send', first)
  unavailable.mockRestore()
  warning.mockRestore()
  expect(sent).toMatchObject({ ok: true })
  expect(JSON.stringify(sent)).not.toContain('__orcaWorkerMailDispatch')
  await chat.restartHostProcess()
  home.db = homeHarness.reopenDatabase()
  peer.db = peerHarness.reopenDatabase()
  setStructuredAgentSessionHost(chat.host)
  const replayed = await call('send-1', 'orchestration.send', first)
  expect(replayed).toMatchObject({ ok: true, result: { mutation: { replayed: true } } })
  expect(JSON.stringify(replayed)).not.toContain('__orcaWorkerMailDispatch')
  expect(peer.db.getUnreadMessages(`dispatch:${own}`)).toHaveLength(1)
  const shown = await call('show-1', 'orchestration.requestShow', { request: 'send-1' })
  expect(shown).toMatchObject({
    ok: true,
    result: { state: 'completed', receipt: { message: { to: 'term_own' } } }
  })
  expect(JSON.stringify(shown)).not.toContain('__orcaWorkerMailDispatch')

  await expect(
    call('send-chat', 'orchestration.send', {
      on: 'Build Box',
      to: formatOrcaSessionAddress(WORKER),
      subject: 'Chat',
      body: 'Review this.'
    })
  ).resolves.toMatchObject({ ok: true })
  await expect(
    call('send-other', 'orchestration.send', {
      on: 'Build Box',
      to: 'term_other',
      subject: 'Private',
      body: 'Not this bot’s work.'
    })
  ).resolves.toMatchObject({ ok: true })
  expect(peer.db.getUnreadMessages(`dispatch:${sessionWorker}`)).toHaveLength(1)
  expect(peer.db.getUnreadMessages(`dispatch:${other}`)).toHaveLength(1)

  const conversation = home.db.openHomePeerMailConversation({
    environmentId: server.environmentId,
    peerFingerprint: 'home',
    localParty: ADDRESS,
    localPaneKey: null
  })
  home.db.insertPeerMailMessage({
    conversationId: conversation.conversation_id,
    remoteParty: 'term_own',
    message: {
      id: 'msg_aaaaaaaaaaaa',
      from: 'worker on Build Box',
      to: ADDRESS,
      subject: 'Question'
    }
  })
  const answer = await call('reply-1', 'orchestration.reply', {
    id: 'msg_aaaaaaaaaaaa',
    body: 'Yes.'
  })
  expect(answer).toMatchObject({ ok: true })
  expect(JSON.stringify(answer)).not.toContain('__orcaWorkerMailDispatch')
  await expect(
    call('reply-1', 'orchestration.reply', { id: 'msg_aaaaaaaaaaaa', body: 'Yes.' })
  ).resolves.toMatchObject({ ok: true, result: { mutation: { replayed: true } } })

  const [delivered] = peer.db.getUnreadMessages(`dispatch:${own}`)
  if (
    !firstPeerDelivery ||
    typeof firstPeerDelivery !== 'object' ||
    Array.isArray(firstPeerDelivery)
  ) {
    throw new Error('The original peer delivery was not captured')
  }
  peer.db.db
    .prepare('UPDATE dispatch_contexts SET assignee_handle = ? WHERE id = ?')
    .run('term_replaced', own)
  const raw = await peerDispatcher.dispatch(
    {
      id: 'duplicate',
      authToken: 'peer',
      method: 'orchestration.peerMailDeliver',
      params: firstPeerDelivery
    },
    { clientKind: 'runtime', pairedDeviceId: 'home-device', authenticatedCallerFingerprint: 'home' }
  )
  expect(raw).toMatchObject({ ok: true, result: { workerDispatchId: own } })
  expect(peer.db.getPeerMailMessage(delivered!.id)?.recipient_dispatch_id).toBe(own)
  const sender = 'sender' in firstPeerDelivery ? firstPeerDelivery.sender : undefined
  if (!sender || typeof sender !== 'object' || Array.isArray(sender)) {
    throw new Error('The original peer sender was not captured')
  }
  const renamed = await peerDispatcher.dispatch(
    {
      id: 'renamed',
      authToken: 'peer',
      method: 'orchestration.peerMailDeliver',
      params: {
        ...firstPeerDelivery,
        senderLabel: 'Renamed computer',
        sender: { ...sender, computer: 'Renamed computer' }
      }
    },
    { clientKind: 'runtime', pairedDeviceId: 'home-device', authenticatedCallerFingerprint: 'home' }
  )
  expect(renamed).toMatchObject({ ok: true, result: { workerDispatchId: own } })
  const changedPayload = await peerDispatcher.dispatch(
    {
      id: 'changed-payload',
      authToken: 'peer',
      method: 'orchestration.peerMailDeliver',
      params: { ...firstPeerDelivery, body: 'Different body' }
    },
    { clientKind: 'runtime', pairedDeviceId: 'home-device', authenticatedCallerFingerprint: 'home' }
  )
  expect(changedPayload).toMatchObject({ ok: true })
  expect(JSON.stringify(changedPayload)).not.toContain('workerDispatchId')
  peer.db.db
    .prepare('UPDATE dispatch_contexts SET assignee_handle = ? WHERE id = ?')
    .run('term_own', own)
  const competing = { ...firstPeerDelivery, messageId: 'msg_eeeeeeeeeeee' }
  const deliverCompeting = (id: string) =>
    peerDispatcher.dispatch(
      { id, authToken: 'peer', method: 'orchestration.peerMailDeliver', params: competing },
      {
        clientKind: 'runtime',
        pairedDeviceId: 'home-device',
        authenticatedCallerFingerprint: 'home'
      }
    )
  const competingResults = await Promise.all([
    deliverCompeting('race-a'),
    deliverCompeting('race-b')
  ])
  expect(competingResults).toEqual([
    expect.objectContaining({
      ok: true,
      result: expect.objectContaining({ workerDispatchId: own })
    }),
    expect.objectContaining({
      ok: true,
      result: expect.objectContaining({ workerDispatchId: own })
    })
  ])
  expect(
    peer.db.getUnreadMessages(`dispatch:${own}`).filter((row) => row.id === 'msg_eeeeeeeeeeee')
  ).toHaveLength(1)
  const outsiderConversation = home.db.openHomePeerMailConversation({
    environmentId: 'env_outsider',
    peerFingerprint: 'outsider',
    localParty: ADDRESS,
    localPaneKey: null
  })
  const outsider = await peerDispatcher.dispatch(
    {
      id: 'outsider',
      authToken: 'peer',
      method: 'orchestration.peerMailDeliver',
      params: {
        conversationId: outsiderConversation.conversation_id,
        messageId: 'msg_bbbbbbbbbbbb',
        to: 'term_own',
        senderLabel: 'Other computer',
        subject: 'Unrelated'
      }
    },
    {
      clientKind: 'runtime',
      pairedDeviceId: 'other-device',
      authenticatedCallerFingerprint: 'outsider'
    }
  )
  expect(outsider).toMatchObject({ ok: true })
  expect(JSON.stringify(outsider)).not.toContain('workerDispatchId')
  expect(peer.db.getPeerMailMessage('msg_bbbbbbbbbbbb')?.recipient_dispatch_id).toBeNull()

  resolveServer.mockResolvedValueOnce({ ...server, pairingRevision: 2 })
  await expect(
    call('re-paired', 'orchestration.send', {
      on: 'Build Box',
      to: 'term_own',
      subject: 'Different pairing',
      body: 'No receipt.'
    })
  ).resolves.toMatchObject({ ok: true })

  oldPeer = true
  await expect(
    call('old-peer', 'orchestration.send', {
      on: 'Build Box',
      to: 'term_own',
      subject: 'Older peer',
      body: 'No receipt.'
    })
  ).resolves.toMatchObject({ ok: true })
  home.db.insertPeerMailMessage({
    conversationId: conversation.conversation_id,
    remoteParty: 'term_own',
    message: {
      id: 'msg_cccccccccccc',
      from: 'worker on Build Box',
      to: ADDRESS,
      subject: 'Old peer question'
    }
  })
  recordMessageSenderDispatch(home.db, 'msg_cccccccccccc', own)
  await expect(
    call('old-peer-reply', 'orchestration.reply', {
      id: 'msg_cccccccccccc',
      body: 'No proven recipient.'
    })
  ).resolves.toMatchObject({ ok: true })
  oldPeer = false

  const nested = peer.db.createRun({
    objective: 'Coordinate helpers',
    coordinatorHandle: 'term_own',
    coordinatorPaneKey: PANE
  })
  await expect(
    call('nested-send', 'orchestration.send', {
      on: 'Build Box',
      to: 'term_own',
      subject: 'Nested',
      body: 'Guide the helpers.'
    })
  ).resolves.toMatchObject({ ok: true })
  expect(
    peer.db.getUnreadMessages(`run:${nested.id}`).some((row) => row.subject === 'Nested')
  ).toBe(true)

  peer.db.db.exec('ALTER TABLE peer_mail_messages DROP COLUMN recipient_dispatch_id')
  await expect(
    call('missing-evidence', 'orchestration.send', {
      on: 'Build Box',
      to: 'term_own',
      subject: 'Still delivered',
      body: 'No receipt.'
    })
  ).resolves.toMatchObject({ ok: true })
  expect(
    peer.db.getUnreadMessages(`run:${nested.id}`).some((row) => row.subject === 'Still delivered')
  ).toBe(true)

  const cards = (await readTestHostJournal(chat.host, SESSION)).items.flatMap((item) =>
    item.body.kind === 'status' && 'workerMailReceipt' in item.body
      ? [item.body.workerMailReceipt]
      : []
  )
  expect(cards).toEqual([
    { recipient: 'Terminal worker', type: 'status', subject: 'Next', body: 'Continue.' },
    { recipient: 'Chat worker', type: 'status', subject: 'Chat', body: 'Review this.' },
    { recipient: 'Terminal worker', type: 'reply', subject: 'Re: Question', body: 'Yes.' },
    { recipient: 'Terminal worker', type: 'status', subject: 'Nested', body: 'Guide the helpers.' }
  ])
})
