import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../db/orchestration-db'
import { ORCHESTRATION_FEDERATION_CONTROL_METHODS } from './federation-control'
import { releaseFederatedWorker } from '../legacy-remote-home/federated-worker-release'
import { reconcileRequestedWorkerTerminalReleases } from '../terminal-authority/release/worker-terminal-release-reconciliation'
import { ORCHESTRATION_FEDERATION_RELEASE_ARCHIVE_RUNTIME_CAPABILITY } from '../../../../shared/orchestration/orchestration-runtime-capabilities'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import {
  LEAF_A,
  LEAF_B,
  PTY_A,
  TAB_ID,
  WORKTREE_ID,
  setupMainOwnedWorkspace
} from '../../terminal/layout/main-owned-workspace-runtime-fixture'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { WorkerTerminalReleaseRuntime } from '../terminal-authority/release/worker-terminal-release-runtime'
import type { RpcContext } from '../../rpc/core'

const HOME_FP = 'home-fp-1'
const EXEC_FP = 'exec-fp-1'
const MINTED_INC = 'pty-mac-1:11111111-1111-4111-8111-111111111111'
const LEGACY_INC = 'exec-epoch-old:pty-mac-1:1'

const databases: OrchestrationDb[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const db of databases.splice(0)) {
    db.close()
  }
})

function makeHostRuntime(
  db: OrchestrationDb,
  runtimeEpoch: string,
  liveness: 'exited' | 'live' | 'unverifiable' = 'exited'
): OrcaRuntimeService {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: federated stop/release reads only these runtime hooks.
  return {
    parts: {
      records: {
        getTerminalPaneKey: () => null,
        getTerminalProcessIncarnation: () => null,
        resolveTerminalHandleByProcessIncarnation: () => null
      },
      host: {
        getRuntimeId: () => runtimeEpoch
      },
      orchestration: {
        getOrchestrationDb: () => db,
        getExistingOrchestrationDb: () => db
      },
      mail: { notifyMessageArrived: () => {} },
      ptyHost: { inspectTerminalProcessIncarnationLiveness: async () => liveness },
      queries: {
        showTerminal: async () => {
          throw new Error('terminal_not_found')
        },
        listTerminals: async () => []
      },
      registry: { getTerminalLivenessVerdict: () => null },
      tabClose: {
        closeTerminal: async () => {
          throw new Error('terminal_not_found')
        }
      }
    },
    closeBoundTerminalsForDispatch: async () => {}
  } as unknown as OrcaRuntimeService
}

function makeHomeRuntime(
  db: OrchestrationDb,
  execHandler: (method: string, params: unknown) => Promise<unknown>
): WorkerTerminalReleaseRuntime {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: releaseFederatedWorker reads only these runtime hooks.
  return {
    parts: {
      host: {
        getRuntimeId: () => 'home-epoch-1'
      },
      orchestration: {
        getOrchestrationDb: () => db,
        getExistingOrchestrationDb: () => db,
        callOrchestrationWorkerServer: async (_envId: string, method: string, params: unknown) =>
          execHandler(method, params)
      },
      mail: { notifyMessageArrived: () => {} }
    }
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
  const task = homeDb.tasks.createTask({ runId: 'run_legacy_local', spec: 'repro #49602' })
  const dispatchId = homeDb.workerStarts.createStartingWorkerDispatch({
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
  homeDb.federatedWorkerStarts.reconcileFederatedWorkerStart({
    dispatchId,
    state: 'ready',
    stage: 'remote_input_accepted',
    worktreeId: 'repo::/Users/dev/app',
    terminalHandle: 'term_mac_1'
  })
  homeDb.federatedDispatches.updateFederatedDispatchResources({
    dispatchId,
    remoteRuntimeEpoch: 'exec-epoch-old',
    worktreeId: 'repo::/Users/dev/app',
    terminalHandle: 'term_mac_1'
  })
  if (opts.homeWorkerState === 'abandoned') {
    homeDb.workerAbandonment.abandonWorkerDispatch(dispatchId, 'home-epoch-1', 'coordinator')
  } else {
    homeDb.workerStops.beginWorkerStop(dispatchId, 'home-epoch-1')
    homeDb.workerStops.settleWorkerStop(dispatchId)
  }
  if (!opts.omitExecAttachment) {
    execDb.remoteAttachments.createRemoteDispatchAttachment({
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
    execDb.remoteAuthority.prepareRemoteAttachmentAuthority({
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
    execDb.remoteAttachments.recordRemoteAttachmentStage({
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

async function callExec(execRuntime: OrcaRuntimeService, method: string, params: unknown) {
  if (method === 'status.get') {
    return {
      runtimeId: execRuntime.parts.host.getRuntimeId(),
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
        federated: homeDb.federatedDispatches.getFederatedDispatch(dispatchId)!,
        dispatchId,
        requestId: `rel-${liveness}`
      })
      expect(refused.state).toBe('release_unknown')
      expect(execDb.remoteAttachments.getRemoteDispatchAttachment(dispatchId)?.state).toBe('ready')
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
      federated: homeDb.federatedDispatches.getFederatedDispatch(dispatchId)!,
      dispatchId,
      requestId: 'rel-exited'
    })
    expect(released).toMatchObject({ dispatchId, state: 'released', processAction: 'none' })
    expect(execDb.remoteAttachments.getRemoteDispatchAttachment(dispatchId)?.state).toBe(
      'abandoned'
    )
    expect(execDb.remoteAttachments.getRemoteDispatchAttachment(dispatchId)?.stage).toBe('released')
    expect(homeDb.workerDispatches.getWorkerDispatch(dispatchId)?.stage).toBe('released')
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
        federated: homeDb.federatedDispatches.getFederatedDispatch(dispatchId)!,
        dispatchId,
        requestId: `rel-keep-${variant.expectedReason}`
      })
      expect(receipt).toMatchObject({ state: 'retained', reason: variant.expectedReason })
      expect(
        execDb.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)?.release_state
      ).not.toBe('released')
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
      federated: missing.homeDb.federatedDispatches.getFederatedDispatch(missing.dispatchId)!,
      dispatchId: missing.dispatchId,
      requestId: 'rel-missing'
    })
    expect(missingReceipt.state).toBe('release_unknown')
    expect(missing.homeDb.workerDispatches.getWorkerDispatch(missing.dispatchId)?.stage).not.toBe(
      'released'
    )

    // When the shell PTY is still present and only the agent exit hook fired, no-resource release
    // and stop must NOT settle as exited without closing the live terminal.
    const liveShell = seedPair({
      execAttachmentState: 'ready',
      homeWorkerState: 'abandoned'
    })
    liveShell.execDb.db
      .prepare('DELETE FROM worker_terminal_resources WHERE owner_dispatch_id = ?')
      .run(liveShell.dispatchId)
    const liveShellHost = makeHostRuntime(liveShell.execDb, 'exec-epoch-old', 'live')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: federated release reads only these runtime hooks.
    const liveShellRuntime = {
      ...liveShellHost,
      parts: {
        records: {
          getTerminalPaneKey: () => 'tab-1:leaf-1',
          getTerminalProcessIncarnation: () => MINTED_INC,
          resolveTerminalHandleByProcessIncarnation: () => null
        },
        host: liveShellHost.parts.host,
        orchestration: liveShellHost.parts.orchestration,
        queries: { showTerminal: async () => ({ handle: 'term_mac_1', connected: true }) },
        registry: { getTerminalLivenessVerdict: () => ({ status: 'live' }) },
        agents: { checkTerminalAgentPresence: async () => 'exited' }
      }
    } as unknown as OrcaRuntimeService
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
      federated: liveShell.homeDb.federatedDispatches.getFederatedDispatch(liveShell.dispatchId)!,
      dispatchId: liveShell.dispatchId,
      requestId: 'rel-live-shell-agent-exited'
    })
    expect(liveShellReceipt.state).toBe('release_unknown')
    expect(
      liveShell.execDb.remoteAttachments.getRemoteDispatchAttachment(liveShell.dispatchId)?.state
    ).toBe('ready')
    expect(
      liveShell.execDb.remoteAttachments.getRemoteDispatchAttachment(liveShell.dispatchId)?.stage
    ).not.toBe('released')
  })
})

describe('federated worker stale durable handle reminting (#18803)', () => {
  const PANE_KEY = makePaneKey(TAB_ID, LEAF_A)
  const INCARNATION_ID = '11111111-1111-4111-8111-111111111111'
  const INCARNATION = `${PTY_A}:${INCARNATION_ID}`
  const LOCAL_HOST_SCOPE = JSON.stringify({ kind: 'local', hostId: 'local' })

  async function setupLiveFederatedRuntime(opts?: {
    dispatchId?: string
    attachmentState?: 'ready' | 'succeeded'
    hostScope?: string | null
    recordedPaneKey?: string
    incarnationId?: string
  }) {
    const db = new OrchestrationDb(':memory:')
    databases.push(db)
    const workspace = await setupMainOwnedWorkspace()
    const { runtime, stopped, handleOf } = workspace
    // Avoid kicking off an unrelated background dynamic import during short-lived unit tests.
    vi.spyOn(runtime.parts.mail, 'ensureOrchestrationPeerMailRelay').mockImplementation(() => {})
    runtime.parts.crew.setOrchestrationDb(db)
    const dispatchId = opts?.dispatchId ?? 'ctx_fed_18803'
    const incarnationId = opts?.incarnationId ?? INCARNATION_ID

    runtime.parts.registry.registerPty(PTY_A, WORKTREE_ID, null, {
      tabId: TAB_ID,
      leafId: LEAF_A,
      incarnationId
    })
    runtime.parts.ingestion.onPtyData(PTY_A, 'worker output line 1\r\nworker output line 2\r\n', 1)
    const durableHandle = handleOf(PTY_A)

    db.remoteAttachments.createRemoteDispatchAttachment({
      dispatchId,
      runId: 'run-home',
      taskId: 'task_remote_18803',
      homePeerFingerprint: HOME_FP,
      protocolVersion: 3,
      runtimeEpoch: runtime.parts.host.getRuntimeId(),
      mutationReceipt: {
        callerFingerprint: HOME_FP,
        requestId: `attach-${dispatchId}`,
        method: 'orchestration.federationAttachStart',
        payloadHash: 'hash-18803'
      }
    })
    db.remoteAuthority.prepareRemoteAttachmentAuthority({
      dispatchId,
      paneKey: opts?.recordedPaneKey ?? PANE_KEY,
      processIncarnation: INCARNATION,
      worktreeId: WORKTREE_ID,
      terminalHandle: durableHandle,
      setupState: 'not_applicable',
      effects: [{ kind: 'terminal', action: 'created', id: durableHandle }],
      hostScope: opts && 'hostScope' in opts ? opts.hostScope : LOCAL_HOST_SCOPE,
      terminalOwnership: 'created'
    })
    db.remoteAuthority.markRemoteAttachmentReady(dispatchId)
    if (opts?.attachmentState === 'succeeded') {
      db.remoteAttachments.recordRemoteAttachmentStage({
        dispatchId,
        stage: 'succeeded',
        state: 'succeeded'
      })
    }

    return { db, runtime, dispatchId, durableHandle, stopped }
  }

  function readShownTerminalHandle(value: unknown): string | null {
    if (typeof value !== 'object' || value === null || !('terminal' in value)) {
      return null
    }
    const { terminal } = value
    if (typeof terminal !== 'object' || terminal === null || !('handle' in terminal)) {
      return null
    }
    return typeof terminal.handle === 'string' ? terminal.handle : null
  }

  it('remints a live handle for show, fleet snapshot, read, readOutput, agent presence, and stop without leaking the PTY', async () => {
    const { db, runtime, dispatchId, durableHandle, stopped } = await setupLiveFederatedRuntime()
    // Simulate renderer graph reload / handle invalidation while the PTY keeps running.
    runtime.parts.records.terminalHandleRetirement.retireAllOfPty(PTY_A)

    const shown = await callExec(runtime, 'orchestration.federationShow', { dispatchId })
    expect(shown).toMatchObject({
      observation: { status: 'live', exactWorker: true }
    })
    const remintedHandle = readShownTerminalHandle(shown)
    expect(remintedHandle).toMatch(/^term_/)
    expect(remintedHandle).not.toBe(durableHandle)

    expect(
      await callExec(runtime, 'orchestration.federationFleetSnapshot', {
        dispatchIds: [dispatchId]
      })
    ).toMatchObject({
      items: [{ dispatchId, observation: { status: 'live', exactWorker: true } }]
    })

    expect(await callExec(runtime, 'orchestration.federationRead', { dispatchId })).toMatchObject({
      terminal: {
        handle: remintedHandle,
        tail: ['worker output line 1', 'worker output line 2']
      }
    })

    expect(
      await callExec(runtime, 'orchestration.federationReadOutput', { dispatchId })
    ).toMatchObject({
      output: {
        status: { liveness: 'live' },
        terminal: {
          handle: remintedHandle,
          tail: ['worker output line 1', 'worker output line 2']
        }
      }
    })

    // Agent presence checks must target the reminted live handle, not the stale durable handle.
    const presenceSpy = vi
      .spyOn(runtime.parts.agents, 'checkTerminalAgentPresence')
      .mockResolvedValueOnce('exited')
    expect(await callExec(runtime, 'orchestration.federationShow', { dispatchId })).toMatchObject({
      terminal: { handle: remintedHandle },
      observation: { status: 'exited', exactWorker: true }
    })
    expect(presenceSpy).toHaveBeenCalledWith(remintedHandle, expect.any(Number))

    // Re-retire so federationStop itself performs the incarnation remint and closes the live PTY.
    runtime.parts.records.terminalHandleRetirement.retireAllOfPty(PTY_A)
    expect(await callExec(runtime, 'orchestration.federationStop', { dispatchId })).toMatchObject({
      dispatchId,
      state: 'stopped',
      alreadySettled: false,
      processAction: 'closed_agent_terminal'
    })
    expect(stopped).toEqual([PTY_A])
    expect(db.remoteAttachments.getRemoteDispatchAttachment(dispatchId)?.state).toBe('stopped')
  })

  it('closes the live reminted PTY on federationRelease and recovery reconciliation after the durable handle goes stale', async () => {
    const { db, runtime, dispatchId, stopped } = await setupLiveFederatedRuntime({
      dispatchId: 'ctx_fed_18803_release',
      attachmentState: 'succeeded'
    })
    runtime.parts.records.terminalHandleRetirement.retireAllOfPty(PTY_A)

    expect(
      await callExec(runtime, 'orchestration.federationRelease', { dispatchId })
    ).toMatchObject({
      dispatchId,
      state: 'released',
      processAction: 'closed_agent_terminal'
    })
    expect(stopped).toEqual([PTY_A])
    expect(db.remoteAttachments.getRemoteDispatchAttachment(dispatchId)?.stage).toBe('released')
    expect(db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)?.release_state).toBe(
      'released'
    )

    // Recovery reconciliation must also remint and close rather than staying release_pending.
    const recovery = await setupLiveFederatedRuntime({
      dispatchId: 'ctx_fed_18803_recovery',
      attachmentState: 'succeeded'
    })
    expect(
      recovery.db.remoteReleases.requestRemoteAttachmentTerminalRelease(recovery.dispatchId)
        .disposition
    ).toBe('requested')
    recovery.runtime.parts.records.terminalHandleRetirement.retireAllOfPty(PTY_A)
    await expect(reconcileRequestedWorkerTerminalReleases(recovery.runtime)).resolves.toMatchObject(
      { attempted: 1, released: 1, pending: 0, unknown: 0, retained: 0 }
    )
    expect(recovery.stopped).toEqual([PTY_A])
    expect(
      recovery.db.remoteAttachments.getRemoteDispatchAttachment(recovery.dispatchId)?.stage
    ).toBe('released')
  })

  it('fails closed without closing a replacement PTY, wrong pane, mismatched/null host scope, or transferred custody', async () => {
    // 1. Replacement process reusing the same ptyId and pane with a new incarnationId.
    const replaced = await setupLiveFederatedRuntime({ dispatchId: 'ctx_fed_18803_replaced' })
    replaced.runtime.parts.records.terminalHandleRetirement.retireAllOfPty(PTY_A)
    replaced.runtime.parts.registry.registerPty(PTY_A, WORKTREE_ID, null, {
      tabId: TAB_ID,
      leafId: LEAF_A,
      incarnationId: '22222222-2222-4222-8222-222222222222'
    })
    expect(
      await callExec(replaced.runtime, 'orchestration.federationShow', {
        dispatchId: replaced.dispatchId
      })
    ).toMatchObject({
      terminal: null,
      observation: { status: 'missing', exactWorker: false }
    })
    await expect(
      callExec(replaced.runtime, 'orchestration.federationRead', {
        dispatchId: replaced.dispatchId
      })
    ).rejects.toMatchObject({ code: 'worker_identity_changed' })
    expect(
      await callExec(replaced.runtime, 'orchestration.federationStop', {
        dispatchId: replaced.dispatchId
      })
    ).toMatchObject({ state: 'stop_unknown', processAction: 'none' })
    expect(replaced.stopped).toEqual([])

    // 2. Same incarnationId and host scope but different paneKey -> rejected as identity_changed.
    const wrongPane = await setupLiveFederatedRuntime({
      dispatchId: 'ctx_fed_18803_wrong_pane',
      recordedPaneKey: makePaneKey(TAB_ID, LEAF_B)
    })
    wrongPane.runtime.parts.records.terminalHandleRetirement.retireAllOfPty(PTY_A)
    expect(
      await callExec(wrongPane.runtime, 'orchestration.federationShow', {
        dispatchId: wrongPane.dispatchId
      })
    ).toMatchObject({
      terminal: null,
      observation: { status: 'identity_changed', exactWorker: false }
    })
    expect(
      await callExec(wrongPane.runtime, 'orchestration.federationStop', {
        dispatchId: wrongPane.dispatchId
      })
    ).toMatchObject({ state: 'stop_unknown', processAction: 'none' })
    expect(wrongPane.stopped).toEqual([])

    // 3. Missing or mismatched host_scope -> never remints and never passes release lease check.
    for (const hostScope of [null, JSON.stringify({ kind: 'ssh', targetId: 'other-host' })]) {
      const badScopeStale = await setupLiveFederatedRuntime({
        dispatchId: `ctx_fed_18803_scope_stale_${hostScope === null ? 'null' : 'ssh'}`,
        attachmentState: 'succeeded',
        hostScope
      })
      badScopeStale.runtime.parts.records.terminalHandleRetirement.retireAllOfPty(PTY_A)
      expect(
        await callExec(badScopeStale.runtime, 'orchestration.federationRelease', {
          dispatchId: badScopeStale.dispatchId
        })
      ).toMatchObject({ state: 'retained', reason: 'identity_unproven', processAction: 'none' })
      expect(badScopeStale.stopped).toEqual([])

      // Even when the handle resolves directly, remoteAttachmentLeaseIsCurrent must still fence host_scope.
      const badScopeLive = await setupLiveFederatedRuntime({
        dispatchId: `ctx_fed_18803_scope_live_${hostScope === null ? 'null' : 'ssh'}`,
        attachmentState: 'succeeded',
        hostScope
      })
      expect(
        await callExec(badScopeLive.runtime, 'orchestration.federationRelease', {
          dispatchId: badScopeLive.dispatchId
        })
      ).toMatchObject({ state: 'retained', reason: 'identity_unproven', processAction: 'none' })
      expect(badScopeLive.stopped).toEqual([])
      expect(
        badScopeLive.db.terminalArchives.getWorkerTerminalArchive(badScopeLive.dispatchId)
      ).toBeUndefined()
    }

    // 4. Transferred terminal custody -> prior owner cannot remint or close the successor's PTY.
    const transferred = await setupLiveFederatedRuntime({
      dispatchId: 'ctx_fed_18803_prev',
      attachmentState: 'succeeded'
    })
    const resource = transferred.db.workerTerminals.getWorkerTerminalResourceByOwner(
      transferred.dispatchId
    )!
    transferred.db.workerTerminals.transferWorkerTerminalResourceStatement({
      resourceId: resource.id,
      toDispatchId: 'ctx_fed_18803_next',
      terminalHandle: transferred.durableHandle,
      paneKey: PANE_KEY,
      processIncarnation: INCARNATION,
      hostScope: LOCAL_HOST_SCOPE
    })
    transferred.runtime.parts.records.terminalHandleRetirement.retireAllOfPty(PTY_A)
    expect(
      await callExec(transferred.runtime, 'orchestration.federationShow', {
        dispatchId: transferred.dispatchId
      })
    ).toMatchObject({
      terminal: null,
      observation: { status: 'missing', exactWorker: false }
    })
    expect(
      await callExec(transferred.runtime, 'orchestration.federationRelease', {
        dispatchId: transferred.dispatchId
      })
    ).toMatchObject({ state: 'retained', reason: 'ownership_transferred', processAction: 'none' })
    expect(transferred.stopped).toEqual([])
  })
})
