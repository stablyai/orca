import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../db/orchestration-db'
import { ORCHESTRATION_FEDERATION_CONTROL_METHODS } from './federation-control'
import { stopRemoteAttachment } from './federated-worker-stop-host'
import { releaseFederatedWorker } from '../legacy-remote-home/federated-worker-release'
import { ORCHESTRATION_FEDERATION_RELEASE_ARCHIVE_RUNTIME_CAPABILITY } from '../../../../shared/orchestration/orchestration-runtime-capabilities'
import type { TopoRuntimeService } from '../../topo-runtime'
import type { WorkerTerminalReleaseRuntime } from '../terminal-authority/release/worker-terminal-release-runtime'
import type { RpcContext } from '../../rpc/core'

const HOME_FP = 'home-fp-1'
const EXEC_FP = 'exec-fp-1'
const MINTED_INC = 'pty-mac-1:11111111-1111-4111-8111-111111111111'
const LEGACY_INC = 'exec-epoch-old:pty-mac-1:1'

const databases: OrchestrationDb[] = []
afterEach(() => {
  for (const db of databases.splice(0)) {
    db.close()
  }
})

function makeHostRuntime(
  db: OrchestrationDb,
  runtimeEpoch: string,
  liveness: 'exited' | 'live' | 'unverifiable' = 'exited'
): TopoRuntimeService {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: federated stop/release reads only these runtime hooks.
  return {
    getOrchestrationDb: () => db,
    getExistingOrchestrationDb: () => db,
    getRuntimeId: () => runtimeEpoch,
    showTerminal: async () => {
      throw new Error('terminal_not_found')
    },
    getTerminalPaneKey: () => null,
    getTerminalProcessIncarnation: () => null,
    getTerminalLivenessVerdict: () => null,
    inspectTerminalProcessIncarnationLiveness: async () => liveness,
    closeTerminal: async () => {
      throw new Error('terminal_not_found')
    },
    closeBoundTerminalsForDispatch: async () => {},
    notifyMessageArrived: () => {},
    listTerminals: async () => []
  } as unknown as TopoRuntimeService
}

function makeHomeRuntime(
  db: OrchestrationDb,
  execHandler: (method: string, params: unknown) => Promise<unknown>
): WorkerTerminalReleaseRuntime {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: releaseFederatedWorker reads only these runtime hooks.
  return {
    getOrchestrationDb: () => db,
    getExistingOrchestrationDb: () => db,
    getRuntimeId: () => 'home-epoch-1',
    callOrchestrationWorkerServer: async (_envId: string, method: string, params: unknown) =>
      execHandler(method, params),
    notifyMessageArrived: () => {}
  } as unknown as WorkerTerminalReleaseRuntime
}

function seedPair(opts: {
  execAttachmentState: 'ready' | 'stopped' | 'abandoned' | 'stop_unknown'
  homeWorkerState: 'abandoned' | 'stopped'
  incarnation?: string
  omitExecAttachment?: boolean
  userKept?: boolean
}): { homeDb: OrchestrationDb; execDb: OrchestrationDb; dispatchId: string } {
  const homeDb = new OrchestrationDb(':memory:')
  const execDb = new OrchestrationDb(':memory:')
  databases.push(homeDb, execDb)
  const task = homeDb.createTask({ runId: 'run_legacy_local', spec: 'repro #49602' })
  const dispatchId = homeDb.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskId: task.id,
    startOptions: { agent: 'kimi' },
    federation: {
      environmentId: 'env-mac',
      environmentName: 'Mac',
      peerFingerprint: EXEC_FP,
      protocolVersion: 3
    }
  }).dispatch.id
  homeDb.reconcileFederatedWorkerStart({
    dispatchId,
    state: 'ready',
    stage: 'remote_input_accepted',
    worktreeId: 'repo::/Users/dev/app',
    terminalHandle: 'term_mac_1'
  })
  homeDb.updateFederatedDispatchResources({
    dispatchId,
    remoteRuntimeEpoch: 'exec-epoch-old',
    worktreeId: 'repo::/Users/dev/app',
    terminalHandle: 'term_mac_1'
  })
  if (opts.homeWorkerState === 'abandoned') {
    homeDb.abandonWorkerDispatch(dispatchId, 'home-epoch-1', 'coordinator')
  } else {
    homeDb.beginWorkerStop(dispatchId, 'home-epoch-1')
    homeDb.settleWorkerStop(dispatchId)
  }
  if (!opts.omitExecAttachment) {
    execDb.createRemoteDispatchAttachment({
      dispatchId,
      runId: 'run_legacy_local',
      taskId: task.id,
      homePeerFingerprint: HOME_FP,
      protocolVersion: 3,
      runtimeEpoch: 'exec-epoch-old',
      mutationReceipt: {
        callerFingerprint: HOME_FP,
        requestId: `attach-${dispatchId}`,
        method: 'orchestration.federationAttach',
        payloadHash: 'hash-1'
      }
    })
    execDb.prepareRemoteAttachmentAuthority({
      dispatchId,
      paneKey: 'tab-1:leaf-1',
      processIncarnation: opts.incarnation ?? MINTED_INC,
      worktreeId: 'repo::/Users/dev/app',
      terminalHandle: 'term_mac_1',
      setupState: 'completed',
      effects: [{ action: 'created_agent_terminal', handle: 'term_mac_1' }],
      hostScope: 'local',
      terminalOwnership: 'created'
    })
    execDb.recordRemoteAttachmentStage({
      dispatchId,
      stage:
        opts.execAttachmentState === 'ready' ? 'remote_input_accepted' : opts.execAttachmentState,
      state: opts.execAttachmentState
    })
    if (opts.userKept) {
      execDb.db
        .prepare(
          "UPDATE worker_terminal_resources SET release_state = 'retained', retained_reason = 'user_kept' WHERE owner_dispatch_id = ?"
        )
        .run(dispatchId)
    }
  }
  return { homeDb, execDb, dispatchId }
}

async function callExec(execRuntime: TopoRuntimeService, method: string, params: unknown) {
  if (method === 'status.get') {
    return {
      runtimeId: execRuntime.getRuntimeId(),
      capabilities: [ORCHESTRATION_FEDERATION_RELEASE_ARCHIVE_RUNTIME_CAPABILITY]
    }
  }
  const def = ORCHESTRATION_FEDERATION_CONTROL_METHODS.find((m) => m.name === method)
  if (!def) {
    throw new Error(`unknown method ${method}`)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test passes method-matched params validated by each federation control schema.
  const typedParams = params as never
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: federation control handlers only read runtime and authenticatedCallerFingerprint.
  const ctx = {
    runtime: execRuntime,
    authenticatedCallerFingerprint: HOME_FP
  } as unknown as RpcContext
  return def.handler(typedParams, ctx)
}

describe('federated worker stop and release reconciliation after paired host restart (#49602)', () => {
  it('settles federationStop from ready or stop_unknown when the recorded process is proven exited', async () => {
    const { execDb, dispatchId } = seedPair({
      execAttachmentState: 'stop_unknown',
      homeWorkerState: 'abandoned'
    })
    const receipt = await stopRemoteAttachment(
      makeHostRuntime(execDb, 'exec-epoch-new', 'exited'),
      {
        dispatchId
      }
    )
    expect(receipt).toMatchObject({ dispatchId, state: 'stopped', alreadySettled: false })
    expect(execDb.getRemoteDispatchAttachment(dispatchId)?.state).toBe('stopped')
  })

  it('releases a stopped or abandoned remote attachment once its minted process is proven exited', async () => {
    const { homeDb, execDb, dispatchId } = seedPair({
      execAttachmentState: 'stopped',
      homeWorkerState: 'stopped'
    })
    const resource = execDb.getWorkerTerminalResourceByOwner(dispatchId)!
    execDb.storeWorkerTerminalArchive({
      dispatchId,
      resourceId: resource.id,
      kind: 'terminal_tail',
      content: JSON.stringify({
        lines: ['saved output before restart'],
        truncated: false,
        warnings: []
      })
    })
    const execRuntime = makeHostRuntime(execDb, 'exec-epoch-new', 'exited')
    const homeRuntime = makeHomeRuntime(homeDb, (m, p) => callExec(execRuntime, m, p))
    const receipt = await releaseFederatedWorker({
      runtime: homeRuntime,
      server: {
        environmentId: 'env-mac',
        name: 'Mac',
        peerFingerprint: EXEC_FP,
        pairingRevision: 1
      },
      federated: homeDb.getFederatedDispatch(dispatchId)!,
      dispatchId,
      requestId: 'rel-stopped-exited'
    })
    expect(receipt).toMatchObject({ dispatchId, state: 'released', processAction: 'none' })
    expect(execDb.getRemoteDispatchAttachment(dispatchId)?.stage).toBe('released')
    expect(execDb.getRemoteDispatchAttachment(dispatchId)?.terminal_handle).toBe('term_mac_1')
    expect(execDb.getWorkerTerminalResourceByOwner(dispatchId)?.release_state).toBe('released')
    expect(homeDb.getWorkerDispatch(dispatchId)?.stage).toBe('released')
    // Post-release federationReadOutput must still read the saved archive.
    const readAfterRelease = await callExec(execRuntime, 'orchestration.federationReadOutput', {
      dispatchId
    })
    expect(readAfterRelease).toMatchObject({
      dispatchId,
      output: {
        source: 'terminal',
        archived: true,
        terminal: { tail: ['saved output before restart'] }
      }
    })
  })

  it('releases an abandoned federated Dispatch whose host attachment is still ready only when process exit is proven', async () => {
    const { homeDb, execDb, dispatchId } = seedPair({
      execAttachmentState: 'ready',
      homeWorkerState: 'abandoned'
    })
    // Live and unverifiable processes must remain fail-closed.
    for (const liveness of ['live', 'unverifiable'] as const) {
      const execRuntime = makeHostRuntime(execDb, 'exec-epoch-new', liveness)
      const homeRuntime = makeHomeRuntime(homeDb, (m, p) => callExec(execRuntime, m, p))
      const refused = await releaseFederatedWorker({
        runtime: homeRuntime,
        server: {
          environmentId: 'env-mac',
          name: 'Mac',
          peerFingerprint: EXEC_FP,
          pairingRevision: 1
        },
        federated: homeDb.getFederatedDispatch(dispatchId)!,
        dispatchId,
        requestId: `rel-${liveness}`
      })
      expect(refused.state).toBe('release_unknown')
      expect(execDb.getRemoteDispatchAttachment(dispatchId)?.state).toBe('ready')
    }
    // Once exit is proven, release settles both hosts cleanly.
    const execRuntime = makeHostRuntime(execDb, 'exec-epoch-new', 'exited')
    const homeRuntime = makeHomeRuntime(homeDb, (m, p) => callExec(execRuntime, m, p))
    const released = await releaseFederatedWorker({
      runtime: homeRuntime,
      server: {
        environmentId: 'env-mac',
        name: 'Mac',
        peerFingerprint: EXEC_FP,
        pairingRevision: 1
      },
      federated: homeDb.getFederatedDispatch(dispatchId)!,
      dispatchId,
      requestId: 'rel-exited'
    })
    expect(released).toMatchObject({ dispatchId, state: 'released', processAction: 'none' })
    expect(execDb.getRemoteDispatchAttachment(dispatchId)?.state).toBe('abandoned')
    expect(execDb.getRemoteDispatchAttachment(dispatchId)?.stage).toBe('released')
    expect(homeDb.getWorkerDispatch(dispatchId)?.stage).toBe('released')
  })

  it('keeps legacy incarnations and user_kept terminals retained even when process liveness reports exited', async () => {
    for (const variant of [
      { incarnation: LEGACY_INC, userKept: false, expectedReason: 'identity_unproven' },
      { incarnation: MINTED_INC, userKept: true, expectedReason: 'user_kept' }
    ]) {
      const { homeDb, execDb, dispatchId } = seedPair({
        execAttachmentState: 'stopped',
        homeWorkerState: 'stopped',
        incarnation: variant.incarnation,
        userKept: variant.userKept
      })
      const execRuntime = makeHostRuntime(execDb, 'exec-epoch-new', 'exited')
      const homeRuntime = makeHomeRuntime(homeDb, (m, p) => callExec(execRuntime, m, p))
      const receipt = await releaseFederatedWorker({
        runtime: homeRuntime,
        server: {
          environmentId: 'env-mac',
          name: 'Mac',
          peerFingerprint: EXEC_FP,
          pairingRevision: 1
        },
        federated: homeDb.getFederatedDispatch(dispatchId)!,
        dispatchId,
        requestId: `rel-keep-${variant.expectedReason}`
      })
      expect(receipt).toMatchObject({ state: 'retained', reason: variant.expectedReason })
      expect(execDb.getWorkerTerminalResourceByOwner(dispatchId)?.release_state).not.toBe(
        'released'
      )
    }
  })

  it('keeps dispatch_not_found fail-closed and refuses no-resource exit settle while the shell PTY is still live', async () => {
    // Missing attachment on host never infers process exit, even across runtime epochs.
    const missing = seedPair({
      execAttachmentState: 'ready',
      homeWorkerState: 'abandoned',
      omitExecAttachment: true
    })
    const restartedExec = makeHostRuntime(missing.execDb, 'exec-epoch-new', 'exited')
    const restartedHome = makeHomeRuntime(missing.homeDb, (m, p) => callExec(restartedExec, m, p))
    const missingReceipt = await releaseFederatedWorker({
      runtime: restartedHome,
      server: {
        environmentId: 'env-mac',
        name: 'Mac',
        peerFingerprint: EXEC_FP,
        pairingRevision: 1
      },
      federated: missing.homeDb.getFederatedDispatch(missing.dispatchId)!,
      dispatchId: missing.dispatchId,
      requestId: 'rel-missing'
    })
    expect(missingReceipt.state).toBe('release_unknown')
    expect(missing.homeDb.getWorkerDispatch(missing.dispatchId)?.stage).not.toBe('released')

    // When the shell PTY is still present and only the agent exit hook fired, no-resource release
    // and stop must NOT settle as exited without closing the live terminal.
    const liveShell = seedPair({
      execAttachmentState: 'ready',
      homeWorkerState: 'abandoned'
    })
    liveShell.execDb.db
      .prepare('DELETE FROM worker_terminal_resources WHERE owner_dispatch_id = ?')
      .run(liveShell.dispatchId)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: federated release reads only these runtime hooks.
    const liveShellRuntime = {
      ...makeHostRuntime(liveShell.execDb, 'exec-epoch-old', 'live'),
      showTerminal: async () => ({ handle: 'term_mac_1', connected: true }),
      getTerminalPaneKey: () => 'tab-1:leaf-1',
      getTerminalProcessIncarnation: () => MINTED_INC,
      getTerminalLivenessVerdict: () => ({ status: 'live' }),
      checkTerminalAgentPresence: async () => 'exited'
    } as unknown as TopoRuntimeService
    const liveShellHome = makeHomeRuntime(liveShell.homeDb, (m, p) =>
      callExec(liveShellRuntime, m, p)
    )
    const liveShellReceipt = await releaseFederatedWorker({
      runtime: liveShellHome,
      server: {
        environmentId: 'env-mac',
        name: 'Mac',
        peerFingerprint: EXEC_FP,
        pairingRevision: 1
      },
      federated: liveShell.homeDb.getFederatedDispatch(liveShell.dispatchId)!,
      dispatchId: liveShell.dispatchId,
      requestId: 'rel-live-shell-agent-exited'
    })
    expect(liveShellReceipt.state).toBe('release_unknown')
    expect(liveShell.execDb.getRemoteDispatchAttachment(liveShell.dispatchId)?.state).toBe('ready')
    expect(liveShell.execDb.getRemoteDispatchAttachment(liveShell.dispatchId)?.stage).not.toBe(
      'released'
    )
  })
})
