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
import { reportWorkerModelWait } from '../../../../orchestration/workers/turn-stops/worker-model-wait-report'
import {
  projectServerOwnedQuietTools,
  readServerOwnedWorker
} from '../../../../../bots/bot-work-server-owned-worker'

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
    creator: { kind: 'system' }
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
  const send = (fields: Record<string, unknown>) =>
    harness.call(
      'orchestration.send',
      { from: 'term_worker', to: `run:${peer.run_id}`, ...fields },
      { runtime: server.runtime }
    )
  try {
    const question = { to: 'bot:Specialist', type: 'question', subject: 'Please review' }
    await expect(send({ ...question, on: 'another-computer' })).rejects.toMatchObject({
      code: 'forbidden'
    })
    await expect(send(question)).rejects.toMatchObject({
      code: 'bot_not_found',
      message: "There is no bot named Specialist on this computer. Ask Home's coordinator instead."
    })

    await send({ type: 'status', subject: 'Compiling', body: 'Step 2 of 3' })
    computer.runtime.ensureOrchestrationPeerMailRelay()
    await vi.waitFor(() =>
      expect(getRemoteDispatch(computer.db, dispatch.id)).toMatchObject({
        progress_note: 'Compiling: Step 2 of 3',
        progress_updated_at: expect.any(String)
      })
    )
    expect(wakes).not.toHaveBeenCalled()
    await expect(
      remoteWorkerShow(computer.runtime, getRemoteDispatch(computer.db, dispatch.id)!)
    ).resolves.toMatchObject({ dispatch: { progressNote: 'Compiling: Step 2 of 3' } })

    expect(
      reportWorkerModelWait(
        server.db,
        { kind: 'local', dispatch: server.db.getDispatchContextById(dispatch.id)! },
        {
          from: 'term_worker',
          kind: 'tool-quiet',
          stretchKey: 'tool',
          waitedMs: 15 * 60_000,
          toolName: 'Bash'
        },
        {
          getDb: () => server.db,
          notify: (handle, type) => server.runtime.notifyMessageArrived(handle, type),
          isWaitingForMail: () => false
        }
      )
    ).toBe(true)
    await vi.waitFor(() => expect(wakes).toHaveBeenCalledTimes(1))
    const quietMessage = wakes.mock.calls[0]?.[2]
    const owned = (await readServerOwnedWorker(computer.runtime, dispatch.id))!
    projectServerOwnedQuietTools(computer.db, new Map([[dispatch.id, owned]]))
    expect(owned.modelWait).toEqual({
      since: expect.any(Number),
      kind: 'tool-quiet',
      toolName: 'Bash',
      lastReported: true
    })
    await send({ type: 'status', subject: 'Compiler is printing output' })
    await vi.waitFor(() =>
      expect(getRemoteDispatch(computer.db, dispatch.id)?.progress_note).toBe(
        'Compiler is printing output'
      )
    )
    const progressed = (await readServerOwnedWorker(computer.runtime, dispatch.id))!
    projectServerOwnedQuietTools(computer.db, new Map([[dispatch.id, progressed]]))
    expect(progressed.modelWait).toBeUndefined()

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
      expect(wakes).toHaveBeenCalledTimes(5)
      expect(getRemoteDispatch(computer.db, dispatch.id)).toMatchObject({
        progress_note: null,
        progress_updated_at: null
      })
    })
    expect(wakes.mock.calls).toEqual([
      [`run:${home.id}`, 'escalation', quietMessage],
      [`run:${home.id}`, 'question'],
      [`run:${home.id}`, 'status'],
      [`run:${home.id}`, 'escalation', escalation.message.id],
      [`run:${home.id}`, 'worker_done']
    ])
    // An older build stores the terminal transition without clearing the new columns.
    computer.db.db
      .prepare('UPDATE remote_dispatches SET progress_note = ? WHERE dispatch_id = ?')
      .run('Old note', dispatch.id)
    await expect(
      remoteWorkerShow(computer.runtime, getRemoteDispatch(computer.db, dispatch.id)!)
    ).resolves.toMatchObject({ dispatch: { progressNote: null } })
  } finally {
    terminal.mockRestore()
    incarnation.mockRestore()
    wakes.mockRestore()
    computer.runtime.stopOrchestrationFederationRelay()
    pulls.abort()
    computer.db.close()
    harness.cleanup()
  }
})
