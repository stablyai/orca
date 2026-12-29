import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeTerminalWait } from '#shared/terminal/runtime/runtime-terminal-contracts'
import '../../../../../orchestration/db/contract-constants'
import '../../../../../orchestration/db/messages/mailbox-routing-page'
import '../../../../../orchestration/db/dispatch-row-writer'
import '../../../../../orchestration/db/attempt-outcome-projection'
import { eraseRpcMethods, isStreamingMethod, type RpcContext } from '../../../../core'
import { ORCHESTRATION_FEDERATION_ATTACH_METHODS } from '../../../../../orchestration/legacy-remote/federation'
import { ORCHESTRATION_FEDERATION_CONTROL_METHODS } from '../../../../../orchestration/legacy-remote/federation-control'
import {
  createWorkerReleaseFixture,
  deferred,
  workerIncarnation,
  workerPaneKey
} from '../release/worker-release.test-fixture'

const cleanups: (() => void | Promise<void>)[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

function setupLocalFixture() {
  const fixture = createWorkerReleaseFixture()
  cleanups.push(() => fixture.db.close())
  return fixture
}

function callFederationMethod(
  methods:
    | typeof ORCHESTRATION_FEDERATION_ATTACH_METHODS
    | typeof ORCHESTRATION_FEDERATION_CONTROL_METHODS,
  name: string,
  params: Record<string, unknown>,
  ctx: RpcContext
) {
  const method = eraseRpcMethods(methods).find((candidate) => candidate.name === name)
  if (!method || isStreamingMethod(method)) {
    throw new Error(`Method not found: ${name}`)
  }
  return method.handler(method.params ? method.params.parse(params) : undefined, ctx)
}

describe('starting worker terminal observation before handover binding', () => {
  it('observes and reads a fresh federated worker while in terminal_readying, and flags replaced incarnations', async () => {
    const { db, runtime } = setupLocalFixture()
    vi.spyOn(runtime.parts.catalog, 'detectProjectLaunchContext').mockResolvedValue({
      agents: ['antigravity'],
      workspaceKind: 'git-worktree',
      executionContext: { kind: 'ssh' }
    })
    const readiness = deferred<RuntimeTerminalWait>()
    vi.spyOn(runtime.parts.input, 'waitForTerminal').mockImplementation(() => readiness.promise)

    const dispatchId = 'ctx_fedstart0001'
    const attachCtx: RpcContext = {
      runtime,
      authenticatedCallerFingerprint: 'home_peer',
      orchestrationMutation: {
        callerFingerprint: 'home_peer',
        requestId: 'attach_start_1',
        method: 'orchestration.federationAttachStart',
        payloadHash: 'hash_start_1'
      }
    }

    const startPromise = callFederationMethod(
      ORCHESTRATION_FEDERATION_ATTACH_METHODS,
      'orchestration.federationAttachStart',
      {
        dispatchId,
        taskId: 'task_fedstart001',
        taskSpec: 'remote work',
        protocolVersion: 3,
        worktree: 'id:repo::worktree',
        agent: 'antigravity'
      },
      attachCtx
    )

    await vi.waitFor(() => {
      expect(db.remoteAttachments.getRemoteDispatchAttachment(dispatchId)?.stage).toBe(
        'terminal_readying'
      )
    })

    // Bound remote attachment authority must still be false before readiness completes.
    expect(
      db.remoteAuthority.isRemoteAttachmentProcessCurrent({
        dispatchId,
        paneKey: workerPaneKey,
        processIncarnation: workerIncarnation
      })
    ).toBe(false)

    const showCtx: RpcContext = {
      runtime,
      authenticatedCallerFingerprint: 'home_peer'
    }

    const shown = await callFederationMethod(
      ORCHESTRATION_FEDERATION_CONTROL_METHODS,
      'orchestration.federationShow',
      { dispatchId },
      showCtx
    )
    expect(shown).toMatchObject({
      terminal: { handle: 'term_worker' },
      observation: { status: 'live', exactWorker: true }
    })

    const read = await callFederationMethod(
      ORCHESTRATION_FEDERATION_CONTROL_METHODS,
      'orchestration.federationReadOutput',
      { dispatchId },
      showCtx
    )
    expect(read).toMatchObject({
      dispatchId,
      output: {
        status: { liveness: 'live' },
        terminal: { tail: ['worker output line 1', 'worker output line 2'] }
      }
    })

    // Process replacement must still report identity_changed, reject reads, and never bind on readiness.
    const replacedIncarnation = 'pty-worker:88888888-8888-4888-8888-888888888888'
    vi.spyOn(runtime.parts.records, 'getTerminalProcessIncarnation').mockImplementation((handle) =>
      handle === 'term_worker' ? replacedIncarnation : null
    )
    vi.spyOn(runtime.parts.orchestration, 'getOrchestrationDispatchAuthority').mockImplementation(
      (handle) =>
        handle === 'term_worker'
          ? {
              runtimeId: runtime.parts.host.getRuntimeId(),
              terminalHandle: handle,
              ptyId: 'pty_worker',
              worktreeId: 'repo::worktree',
              paneKey: workerPaneKey,
              processIncarnation: replacedIncarnation,
              launchTokenHash: null,
              hostScope: { kind: 'local', hostId: 'local' }
            }
          : null
    )
    const shownReplaced = await callFederationMethod(
      ORCHESTRATION_FEDERATION_CONTROL_METHODS,
      'orchestration.federationShow',
      { dispatchId },
      showCtx
    )
    expect(shownReplaced).toMatchObject({
      terminal: null,
      observation: { status: 'identity_changed', exactWorker: false }
    })
    await expect(
      callFederationMethod(
        ORCHESTRATION_FEDERATION_CONTROL_METHODS,
        'orchestration.federationReadOutput',
        { dispatchId },
        showCtx
      )
    ).rejects.toMatchObject({ code: 'worker_identity_changed' })

    readiness.resolve({
      handle: 'term_worker',
      condition: 'tui-idle',
      satisfied: true,
      status: 'running',
      exitCode: null
    })
    const failedReceipt = await startPromise
    expect(failedReceipt).toMatchObject({
      dispatchId,
      state: 'failed'
    })
    expect(
      db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)?.process_incarnation
    ).toBe(workerIncarnation)
    expect(
      db.remoteAuthority.isRemoteAttachmentProcessCurrent({
        dispatchId,
        paneKey: workerPaneKey,
        processIncarnation: replacedIncarnation
      })
    ).toBe(false)
  })

  it('fences pre-bind observation once another active dispatch binds the same pane, and rejects drifted federated creation identity', async () => {
    const { db, runtime } = setupLocalFixture()
    vi.spyOn(runtime.parts.catalog, 'detectProjectLaunchContext').mockResolvedValue({
      agents: ['antigravity'],
      workspaceKind: 'git-worktree',
      executionContext: { kind: 'ssh' }
    })

    // 1. Drifted process between createTerminal and pre-readiness custody must fail without recording custody, while preserving residualResources.
    vi.spyOn(runtime.parts.launches, 'createTerminal').mockResolvedValueOnce({
      handle: 'term_worker',
      worktreeId: 'repo::worktree',
      title: 'worker',
      ptyId: 'pty-worker',
      incarnationId: '00000000-0000-4000-8000-000000000000'
    })
    const driftedId = 'ctx_feddrift0001'
    const driftedReceipt = await callFederationMethod(
      ORCHESTRATION_FEDERATION_ATTACH_METHODS,
      'orchestration.federationAttachStart',
      {
        dispatchId: driftedId,
        taskId: 'task_feddrift001',
        taskSpec: 'drifted start',
        protocolVersion: 3,
        worktree: 'id:repo::worktree',
        agent: 'antigravity'
      },
      {
        runtime,
        authenticatedCallerFingerprint: 'home_peer',
        orchestrationMutation: {
          callerFingerprint: 'home_peer',
          requestId: 'attach_drift_1',
          method: 'orchestration.federationAttachStart',
          payloadHash: 'hash_drift_1'
        }
      }
    )
    expect(driftedReceipt).toMatchObject({
      dispatchId: driftedId,
      state: 'failed',
      residualResources: [expect.objectContaining({ kind: 'terminal', id: 'term_worker' })]
    })
    expect(db.workerTerminals.getWorkerTerminalResourceByOwner(driftedId)).toBeUndefined()

    // 2. If a second active remote attachment binds the same pane, the earlier unbound start can no longer read it.
    const readiness = deferred<RuntimeTerminalWait>()
    vi.spyOn(runtime.parts.input, 'waitForTerminal').mockImplementation(() => readiness.promise)
    const firstId = 'ctx_fedfirst0001'
    const firstStart = callFederationMethod(
      ORCHESTRATION_FEDERATION_ATTACH_METHODS,
      'orchestration.federationAttachStart',
      {
        dispatchId: firstId,
        taskId: 'task_fedfirst001',
        taskSpec: 'first remote work',
        protocolVersion: 3,
        worktree: 'id:repo::worktree',
        agent: 'antigravity'
      },
      {
        runtime,
        authenticatedCallerFingerprint: 'home_peer',
        orchestrationMutation: {
          callerFingerprint: 'home_peer',
          requestId: 'attach_first_1',
          method: 'orchestration.federationAttachStart',
          payloadHash: 'hash_first_1'
        }
      }
    )
    await vi.waitFor(() => {
      expect(db.remoteAttachments.getRemoteDispatchAttachment(firstId)?.stage).toBe(
        'terminal_readying'
      )
    })

    const secondId = 'ctx_fedsecond001'
    db.remoteAttachments.createRemoteDispatchAttachment({
      dispatchId: secondId,
      runId: 'run_second',
      taskId: 'task_second',
      homePeerFingerprint: 'other_home',
      protocolVersion: 3,
      runtimeEpoch: runtime.parts.host.getRuntimeId(),
      mutationReceipt: {
        callerFingerprint: 'other_home',
        requestId: 'attach_second_1',
        method: 'orchestration.federationAttachStart',
        payloadHash: 'hash_second_1'
      }
    })
    db.remoteAuthority.prepareRemoteAttachmentAuthority({
      dispatchId: secondId,
      paneKey: workerPaneKey,
      processIncarnation: workerIncarnation,
      worktreeId: 'repo::worktree',
      terminalHandle: 'term_worker',
      setupState: 'not_applicable',
      effects: [],
      hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
      terminalOwnership: 'external'
    })
    db.remoteAuthority.markRemoteAttachmentReady(secondId)

    const showCtx: RpcContext = { runtime, authenticatedCallerFingerprint: 'home_peer' }
    const fencedShow = await callFederationMethod(
      ORCHESTRATION_FEDERATION_CONTROL_METHODS,
      'orchestration.federationShow',
      { dispatchId: firstId },
      showCtx
    )
    expect(fencedShow).toMatchObject({
      terminal: null,
      observation: { status: 'identity_changed', exactWorker: false }
    })
    await expect(
      callFederationMethod(
        ORCHESTRATION_FEDERATION_CONTROL_METHODS,
        'orchestration.federationReadOutput',
        { dispatchId: firstId },
        showCtx
      )
    ).rejects.toMatchObject({ code: 'worker_identity_changed' })

    // Even after the competing attachment settles, the identity conflict keeps firstId fenced.
    db.remoteStops.beginRemoteAttachmentStop(secondId)
    db.remoteStops.settleRemoteAttachmentStop(secondId)
    const fencedAfterSettle = await callFederationMethod(
      ORCHESTRATION_FEDERATION_CONTROL_METHODS,
      'orchestration.federationShow',
      { dispatchId: firstId },
      showCtx
    )
    expect(fencedAfterSettle).toMatchObject({
      terminal: null,
      observation: { status: 'identity_changed', exactWorker: false }
    })

    readiness.reject(new Error('aborted'))
    await firstStart

    // A definitive readiness failure must not backfill identity over the competing active owner.
    const fencedAfterFailure = await callFederationMethod(
      ORCHESTRATION_FEDERATION_CONTROL_METHODS,
      'orchestration.federationShow',
      { dispatchId: firstId },
      showCtx
    )
    expect(fencedAfterFailure).toMatchObject({
      terminal: null,
      observation: { status: 'identity_changed', exactWorker: false }
    })
    await expect(
      callFederationMethod(
        ORCHESTRATION_FEDERATION_CONTROL_METHODS,
        'orchestration.federationReadOutput',
        { dispatchId: firstId },
        showCtx
      )
    ).rejects.toMatchObject({ code: 'worker_identity_changed' })
  })
})
