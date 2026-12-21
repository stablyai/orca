import { expect, it, vi } from 'vitest'
import { z } from 'zod'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { OrcaRuntimeService } from '../../../../orca-runtime'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { getRemoteDispatch } from '../../../../orchestration/db/remote-owned/remote-dispatch-records'
import { openRemoteRunLink } from '../../../../orchestration/db/remote-owned/remote-run-links'
import { reserveRemotePlacement } from '../../../../orchestration/db/remote-owned/remote-placements'
import { RpcDispatcher } from '../../../dispatcher'
import { ORCHESTRATION_METHODS } from '../orchestration'
import { remoteWorkerShow } from '../../../../orchestration/federation/remote-owned/remote-owned-reads'
import { readWorkerDock } from '../../../../orchestration/dock/worker-dock-read'
import { subscribeWorkerDock } from '../../../../orchestration/dock/worker-dock-stream'
import {
  createOrcaSessionId,
  formatOrcaSessionAddress
} from '../../../../../../shared/agent-session/identity/orca-session-address'

const pairing = 'fingerprint_home'
const paired = {
  environmentId: 'env_s',
  name: 'Build Box',
  peerFingerprint: 'fingerprint_server',
  homePeerFingerprint: pairing
}

it('relays a paired worker status as progress at home and still wakes for actionable mail', async () => {
  const harness = createOrchestrationRpcHarness()
  const server = harness.setup(false)
  const dispatcher = new RpcDispatcher({ runtime: server.runtime, methods: ORCHESTRATION_METHODS })
  const pulls = new AbortController()
  const runtime = new OrcaRuntimeService(null, undefined, {
    orchestrationEnvironmentTransport: {
      resolve: () => paired,
      call: async (_selector, method, params) => {
        if (method === 'status.get') {
          return {
            id: method,
            ok: true,
            result: server.runtime.getStatus(),
            _meta: { runtimeId: server.runtime.getRuntimeId() }
          }
        }
        return dispatcher.dispatch(
          {
            id: method,
            authToken: 'home',
            method,
            params: method === 'orchestration.peerMailPull' ? { waitMs: 20 } : params,
            orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION
          },
          {
            authenticatedCallerFingerprint: pairing,
            pairedDeviceId: 'device_home',
            clientKind: 'runtime',
            signal: pulls.signal
          }
        )
      }
    }
  })
  const computer = { runtime, db: new OrchestrationDb(':memory:') }
  computer.runtime.setOrchestrationDb(computer.db)
  const session = createOrcaSessionId(() => '22222222-2222-4222-8222-222222222222')
  const party = formatOrcaSessionAddress(session)

  const home = computer.db.createRun({
    objective: 'Build the project',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: null
  })
  const link = openRemoteRunLink(computer.db, home.id, paired)
  const peer = server.db.admitPeerRun({
    peerFingerprint: pairing,
    peerRun: { runId: home.id, conversationId: link.conversation_id, label: 'Home' }
  })
  const task = server.db.createTask({ runId: peer.run_id, spec: 'Build' })
  reserveRemotePlacement(computer.db, {
    link,
    taskId: task.id,
    requestKey: 'remote-start',
    create: { spec: 'Build' },
    creator: { kind: 'session', orcaSessionId: session }
  })
  const { dispatch } = server.db.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    taskId: task.id,
    maxDepth: 10,
    startOptions: { agent: 'codex' }
  })
  const paneKey = 'tab_worker:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  server.db.prepareStartingWorkerAuthority({
    dispatchId: dispatch.id,
    handle: 'term_worker',
    paneKey,
    processIncarnation: 'test:worker:1',
    worktreeId: 'worktree',
    effects: [],
    setupState: 'not_applicable'
  })
  server.db.markWorkerDispatchReady(dispatch.id)
  const terminal = vi.spyOn(server.runtime, 'getTerminalPaneKey').mockReturnValue(paneKey)
  const incarnation = vi
    .spyOn(server.runtime, 'getTerminalProcessIncarnation')
    .mockReturnValue('test:worker:1')
  const wakes = vi.spyOn(computer.runtime, 'notifyMessageArrived')
  const dock = vi.fn<(snapshot: ReturnType<typeof readWorkerDock>) => void>()
  const unsubscribe = subscribeWorkerDock(computer.db, party, dock, undefined, true, true)
  const send = (fields: Record<string, unknown>) =>
    harness.call(
      'orchestration.send',
      { from: 'term_worker', to: `run:${peer.run_id}`, ...fields },
      { runtime: server.runtime }
    )
  try {
    await send({ type: 'status', subject: 'Compiling', body: 'Step 2 of 3' })
    computer.runtime.ensureOrchestrationPeerMailRelay()
    await vi.waitFor(() =>
      expect(getRemoteDispatch(computer.db, dispatch.id)).toMatchObject({
        progress_note: 'Compiling: Step 2 of 3',
        progress_updated_at: expect.any(String)
      })
    )
    expect(dock.mock.lastCall?.[0].rows).toMatchObject([
      {
        dispatchId: dispatch.id,
        state: 'running',
        progressNote: 'Compiling: Step 2 of 3',
        ownerActionsAvailable: false,
        stoppable: false
      }
    ])
    expect(
      readWorkerDock(computer.db, {
        party,
        direction: 'around',
        currentOnly: true,
        includeRows: false
      })
    ).toMatchObject({ identities: [{ dispatchId: dispatch.id, state: 'running' }], rows: [] })
    expect(
      readWorkerDock(computer.db, {
        party: formatOrcaSessionAddress(
          createOrcaSessionId(() => '33333333-3333-4333-8333-333333333333')
        ),
        direction: 'around',
        currentOnly: true
      }).identities
    ).toEqual([])
    expect(wakes).not.toHaveBeenCalled()
    await expect(
      remoteWorkerShow(computer.runtime, getRemoteDispatch(computer.db, dispatch.id)!)
    ).resolves.toMatchObject({ dispatch: { progressNote: 'Compiling: Step 2 of 3' } })

    await send({ type: 'question', subject: 'Keep the flag?' })
    await send({ type: 'status', threadId: 'msg_waiting', subject: 'Re: Question' })
    const sendReceipt = z.object({ message: z.object({ id: z.string() }) })
    const escalation = sendReceipt.parse(
      await send({ type: 'escalation', subject: 'Build failed' })
    )
    await send({
      type: 'worker_done',
      subject: 'Done',
      body: 'Build finished.',
      payload: JSON.stringify({ taskId: task.id, dispatchId: dispatch.id, outcome: 'succeeded' })
    })
    await vi.waitFor(() => {
      expect(wakes).toHaveBeenCalledTimes(4)
      expect(getRemoteDispatch(computer.db, dispatch.id)).toMatchObject({
        progress_note: null,
        progress_updated_at: null
      })
    })
    expect(wakes.mock.calls).toEqual([
      [`run:${home.id}`, 'question'],
      [`run:${home.id}`, 'status'],
      [`run:${home.id}`, 'escalation', escalation.message.id],
      [`run:${home.id}`, 'worker_done']
    ])
    expect(dock.mock.lastCall?.[0].identities).toEqual([])
    // An older build stores the terminal transition without clearing the new columns.
    const dockVersion = computer.db.workerDockSources.version(session)
    computer.db.db
      .prepare('UPDATE remote_dispatches SET progress_note = ? WHERE dispatch_id = ?')
      .run('Old note', dispatch.id)
    expect(computer.db.workerDockSources.version(session)).toBe(dockVersion)
    await expect(
      remoteWorkerShow(computer.runtime, getRemoteDispatch(computer.db, dispatch.id)!)
    ).resolves.toMatchObject({ dispatch: { progressNote: null } })
  } finally {
    unsubscribe()
    terminal.mockRestore()
    incarnation.mockRestore()
    wakes.mockRestore()
    computer.runtime.stopOrchestrationFederationRelay()
    pulls.abort()
    computer.db.close()
    harness.cleanup()
  }
})
