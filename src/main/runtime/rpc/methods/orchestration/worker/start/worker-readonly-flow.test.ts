import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
  ORCHESTRATION_FEDERATION_RUNTIME_CAPABILITY,
  ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY,
  ORCHESTRATION_WORKER_READONLY_RUNTIME_CAPABILITY
} from '../../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerProcessIncarnation
} from '../../../../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { captureReadOnlyGitSnapshot } from '../../../../../orchestration/workers/readonly/worker-readonly-git-snapshot'
import { buildStoredDispatchBriefPreamble } from '../../../../../orchestration/workers/launch/dispatch-brief-delivery'
import {
  registerReadOnlyWorkerSession,
  resolveWorkerReadOnlySessionMode
} from '../../structured-workers/worker-readonly-session-registry'
import { deliverAndSettleWorkerStartReadiness } from './readiness/worker-start-readiness-settlement'
import { withRetryWorkerLaunchDefaults } from './worker-retry-launch-defaults'
import {
  captureReadOnlyBaselineBeforeCarriedBrief,
  createLocalReadOnlyTracker,
  finalizeLocalWorkerReadOnlyStart
} from '../../../../../orchestration/workers/readonly/worker-readonly-orchestration'
import { createStructuredAgentSessionOutgrownRetirement } from '../../../../../../native-chat/agent-session-wire/delivery/structured-agent-session-outgrown-retirement'
import { startFederatedWorker } from '../../../../../orchestration/legacy-remote-home/federated-worker-start'
import { startRemoteOwnedWorker } from '../../../../../orchestration/federation/remote-owned/remote-owned-start'
import { sendRemoteMessage } from '../../../../../orchestration/legacy-remote/send-remote'
import { RpcDispatcher } from '../../../../dispatcher'
import {
  ADDRESS_X,
  createSessionCallerHarness,
  orchestrationRequest,
  resultOf,
  SESSION_X,
  SESSION_Y,
  sessionRecord,
  WORKSPACE_X
} from '../../../../orchestration/callers/session.test-fixture'
import { ORCHESTRATION_SEND_METHODS } from '../../messaging/send-methods'
import { ORCHESTRATION_WORKER_LAUNCH_HANDLER } from '../../../../../../../cli/orchestration/workers/worker-launch-handler'
import { RuntimeClientError } from '../../../../../../../cli/runtime/connection/types'

const hostRef = vi.hoisted((): { current: object | null } => ({ current: null }))
vi.mock(
  '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry',
  () => ({
    getStructuredAgentSessionHost: () => hostRef.current,
    onStructuredAgentSessionHostChanged: () => () => {}
  })
)

const tempDirs: string[] = []

function initTempGitRepo(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'orca-readonly-flow-'))
  tempDirs.push(dir)
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir, stdio: 'ignore' })
  writeFileSync(path.join(dir, 'file.txt'), 'original\n', 'utf8')
  execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' })
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('worker-start --readonly -> worker_done flow', () => {
  async function setupWorker(repoPath: string, readonly: boolean) {
    const h = createSessionCallerHarness(hostRef)
    const run = h.db.createRun({
      objective: 'Readonly audit',
      coordinatorHandle: ADDRESS_X,
      coordinatorPaneKey: `session:${SESSION_X}`,
      coordinatorOrcaSessionId: SESSION_X
    })
    const handle = mintStructuredWorkerHandle()
    const paneKey = mintStructuredWorkerPaneKey(SESSION_Y)
    const processIncarnation = structuredWorkerProcessIncarnation(SESSION_Y)
    h.records.set(SESSION_Y, sessionRecord(SESSION_Y))
    vi.spyOn(h.runtime, 'showManagedTerminalWorkspace').mockResolvedValue(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: readonly snapshot reads only path/id/repoId.
      { id: WORKSPACE_X, repoId: 'repo_1', path: repoPath } as never
    )

    const { dispatch, task } = h.db.createStartingWorkerDispatch({
      taskSpec: 'Inspect repository without writing',
      taskRunId: run.id,
      creator: { kind: 'session', orcaSessionId: SESSION_X },
      maxDepth: 2,
      startOptions: readonly ? { readonly: true } : {}
    })
    if (readonly) {
      const baseline = await captureReadOnlyGitSnapshot(repoPath, { sharedWorktree: false })
      h.db.recordWorkerReadOnlyState(dispatch.id, {
        baseline,
        sessionPolicy: 'enforced'
      })
    }
    h.db.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      handle,
      paneKey,
      processIncarnation,
      worktreeId: WORKSPACE_X,
      hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
      terminalOwnership: 'created',
      setupState: 'not_applicable',
      effects: []
    })
    h.db.markWorkerDispatchReady(dispatch.id, [])

    const dispatcher = new RpcDispatcher({
      runtime: h.runtime,
      methods: ORCHESTRATION_SEND_METHODS
    })
    return { h, dispatcher, run, dispatch, task, handle }
  }

  it('verifies a clean readonly worker_done and records readonlyVerification', async () => {
    const repo = initTempGitRepo()
    const { h, dispatcher, dispatch, task, handle } = await setupWorker(repo, true)
    try {
      const response = await dispatcher.dispatch(
        orchestrationRequest(
          'orchestration.send',
          {
            from: handle,
            type: 'worker_done',
            subject: 'Audit clean',
            body: 'Checked files. Found no issues. Done.',
            payload: JSON.stringify({
              taskId: task.id,
              dispatchId: dispatch.id,
              outcome: 'succeeded'
            })
          },
          { sessionId: SESSION_Y }
        )
      )
      const receipt = resultOf(response)
      expect(receipt).toMatchObject({
        lifecycle: { action: 'completed' },
        readonlyVerification: {
          readonly: true,
          method: 'session_policy_and_git_snapshot',
          gitCheck: 'clean',
          status: 'clean'
        }
      })
      const savedTask = h.db.getTask(task.id)!
      expect(savedTask.status).toBe('completed')
      expect(JSON.parse(savedTask.result!)).toMatchObject({
        outcome: 'succeeded',
        readonlyVerification: {
          readonly: true,
          status: 'clean'
        }
      })
    } finally {
      h.close()
    }
  })

  it('accepts worker_done with readonlyViolation without failing the task or reverting files', async () => {
    const repo = initTempGitRepo()
    const { h, dispatcher, dispatch, task, handle } = await setupWorker(repo, true)
    try {
      // Worker writes a new file and modifies an existing file despite --readonly.
      writeFileSync(path.join(repo, 'file.txt'), 'mutated by worker\n', 'utf8')
      writeFileSync(path.join(repo, 'stray.txt'), 'untracked\n', 'utf8')

      const response = await dispatcher.dispatch(
        orchestrationRequest(
          'orchestration.send',
          {
            from: handle,
            type: 'worker_done',
            subject: 'Audit done',
            body: 'Inspected codebase. Found findings. Done.',
            payload: JSON.stringify({
              taskId: task.id,
              dispatchId: dispatch.id,
              outcome: 'succeeded'
            })
          },
          { sessionId: SESSION_Y }
        )
      )
      const receipt = resultOf(response)

      // D1: accepted normally (not rejected, not forced failed, files never auto-reverted).
      expect(receipt).toMatchObject({
        lifecycle: { action: 'completed' },
        readonlyVerification: {
          readonly: true,
          method: 'session_policy_and_git_snapshot',
          gitCheck: 'violation',
          status: 'violation',
          readonlyViolation: {
            headChanged: false,
            added: ['stray.txt'],
            modified: ['file.txt'],
            deleted: []
          }
        }
      })
      expect(existsSync(path.join(repo, 'stray.txt'))).toBe(true)
      expect(readFileSync(path.join(repo, 'file.txt'), 'utf8')).toBe('mutated by worker\n')

      const savedTask = h.db.getTask(task.id)!
      expect(savedTask.status).toBe('completed')
      expect(JSON.parse(savedTask.result!)).toMatchObject({
        readonlyVerification: {
          status: 'violation',
          readonlyViolation: {
            added: ['stray.txt'],
            modified: ['file.txt'],
            deleted: []
          }
        }
      })
    } finally {
      h.close()
    }
  })

  it('keeps a carried-brief baseline capture pending across a rejected worker_done and drops it once one is accepted', async () => {
    const repo = initTempGitRepo()
    const { h, dispatcher, dispatch, task, handle } = await setupWorker(repo, true)
    const registerCarriedCapture = () =>
      createLocalReadOnlyTracker({
        runtime: h.runtime,
        db: h.db,
        readonly: true,
        createsWorktree: true,
        requestedWorktree: 'new-top-level',
        coordinatorWorktreeId: 'wt-coord',
        dispatchId: dispatch.id
      }).finalizePlacement(
        WORKSPACE_X,
        'terminal',
        'codex',
        false,
        { state: 'running', startupPolicy: 'wait-for-setup' },
        true
      )
    const sendDone = (taskId: string) =>
      dispatcher.dispatch(
        orchestrationRequest(
          'orchestration.send',
          {
            from: handle,
            type: 'worker_done',
            subject: 'Audit done',
            body: 'Done.',
            payload: JSON.stringify({ taskId, dispatchId: dispatch.id, outcome: 'succeeded' })
          },
          { sessionId: SESSION_Y }
        )
      )
    try {
      await registerCarriedCapture()
      expect(resultOf(await sendDone('task_unknown'))).toMatchObject({
        lifecycle: { action: 'rejected' }
      })
      // The Dispatch is still open, so its brief fetch still owes the post-Setup capture.
      expect((await captureReadOnlyBaselineBeforeCarriedBrief(dispatch.id))?.gitSnapshot).toBe(
        'enabled'
      )

      await registerCarriedCapture()
      expect(resultOf(await sendDone(task.id))).toMatchObject({
        lifecycle: { action: 'completed' }
      })
      expect(await captureReadOnlyBaselineBeforeCarriedBrief(dispatch.id)).toBeUndefined()
    } finally {
      h.close()
    }
  })

  it('strips caller-spoofed readonlyVerification on non-readonly workers', async () => {
    const repo = initTempGitRepo()
    const { h, dispatcher, dispatch, task, handle } = await setupWorker(repo, false)
    try {
      const response = await dispatcher.dispatch(
        orchestrationRequest(
          'orchestration.send',
          {
            from: handle,
            type: 'worker_done',
            subject: 'Normal done',
            body: 'Finished.',
            payload: JSON.stringify({
              taskId: task.id,
              dispatchId: dispatch.id,
              outcome: 'succeeded',
              readonlyVerification: { readonly: true, method: 'git_snapshot_only', status: 'clean' }
            })
          },
          { sessionId: SESSION_Y }
        )
      )
      const receipt = resultOf(response)
      expect(receipt.readonlyVerification).toBeUndefined()
      expect(JSON.parse(h.db.getTask(task.id)!.result!).readonlyVerification).toBeUndefined()
    } finally {
      h.close()
    }
  })

  it('verifies remote_dispatch_attachments readonly baseline on remote worker_done', async () => {
    const repo = initTempGitRepo()
    const h = createSessionCallerHarness(hostRef)
    try {
      vi.spyOn(h.runtime, 'showManagedTerminalWorkspace').mockResolvedValue(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: readonly snapshot reads only path/id/repoId.
        { id: WORKSPACE_X, repoId: 'repo_1', path: repo } as never
      )
      h.db.createRemoteDispatchAttachment({
        runId: 'run_remote_1',
        dispatchId: 'ctx_remote_1',
        taskId: 'task_remote_1',
        homePeerFingerprint: 'fp-home',
        protocolVersion: 1,
        runtimeEpoch: 'epoch-1',
        depth: 1,
        readonly: true,
        mutationReceipt: {
          callerFingerprint: 'fp-home',
          requestId: 'req-remote-1',
          method: 'orchestration.federationAttachStart',
          payloadHash: 'hash-1'
        }
      })
      const baseline = await captureReadOnlyGitSnapshot(repo, { sharedWorktree: false })
      h.db.recordRemoteAttachmentReadOnlyBaseline('ctx_remote_1', baseline)
      h.db.prepareRemoteAttachmentAuthority({
        dispatchId: 'ctx_remote_1',
        worktreeId: WORKSPACE_X,
        terminalHandle: 'term_remote_1',
        paneKey: 'pane:remote-1',
        processIncarnation: 'inc-1',
        effects: [],
        setupState: 'not_applicable',
        terminalOwnership: 'created'
      })
      h.db.markRemoteAttachmentReady('ctx_remote_1', [])

      writeFileSync(path.join(repo, 'remote-stray.txt'), 'oops\n', 'utf8')
      const attachment = h.db.getRemoteDispatchAttachment('ctx_remote_1')!
      expect(attachment.readonly).toBe(1)
      expect(attachment.readonly_baseline).toBeTruthy()

      const sent = await sendRemoteMessage({
        params: {
          from: 'term_remote_1',
          type: 'worker_done',
          subject: 'Remote done',
          body: 'Done.',
          payload: JSON.stringify({
            taskId: 'task_remote_1',
            dispatchId: 'ctx_remote_1',
            outcome: 'succeeded'
          })
        },
        runtime: h.runtime,
        db: h.db,
        from: 'term_remote_1',
        senderPaneKey: 'pane:remote-1',
        remoteAttachment: attachment,
        processIncarnation: 'inc-1'
      })
      expect(sent.readonlyVerification).toMatchObject({
        readonly: true,
        method: 'git_snapshot_only',
        gitCheck: 'violation',
        status: 'violation',
        readonlyViolation: {
          added: ['remote-stray.txt']
        }
      })
    } finally {
      h.close()
    }
  })

  it('refuses --readonly against paired servers without orchestration.worker-readonly.v1', async () => {
    const h = createSessionCallerHarness(hostRef)
    try {
      const server = {
        environmentId: 'env-old',
        name: 'old-server',
        peerFingerprint: 'fp-old',
        pairingRevision: 1
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: federated start reads only environmentId, name, peerFingerprint, and pairingRevision.
      vi.spyOn(h.runtime, 'resolveOrchestrationWorkerServer').mockResolvedValue(server as never)
      vi.spyOn(h.runtime, 'callOrchestrationWorkerServer').mockResolvedValue({
        runtimeId: 'old-runtime',
        capabilities: [
          ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
          ORCHESTRATION_FEDERATION_RUNTIME_CAPABILITY,
          ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY
        ]
      })

      await expect(
        startFederatedWorker({
          params: {
            spec: 'Audit remotely',
            on: 'old-server',
            worktree: 'id:wt-1',
            agent: 'claude',
            from: ADDRESS_X,
            readonly: true
          },
          runtime: h.runtime,
          db: h.db,
          bindRunId: () => 'run_1',
          taskDeps: undefined,
          orchestrationMutation: {
            callerFingerprint: 'fp-local',
            requestId: 'req-fed-1',
            method: 'orchestration.workerStart',
            payloadHash: 'hash-fed-1'
          }
        })
      ).rejects.toMatchObject({ code: 'incompatible_runtime' })

      await expect(
        startRemoteOwnedWorker(
          h.runtime,
          {
            spec: 'Audit remotely',
            on: 'old-server',
            worktree: 'id:wt-1',
            agent: 'claude',
            from: ADDRESS_X,
            readonly: true
          },
          {
            runtime: h.runtime,
            orchestrationCaller: {
              address: ADDRESS_X,
              terminalHandle: ADDRESS_X,
              paneKey: `session:${SESSION_X}`,
              orcaSessionId: SESSION_X,
              sessionId: SESSION_X,
              workspaceId: WORKSPACE_X
            }
          },
          'req-remote-owned-1'
        )
      ).rejects.toMatchObject({ code: 'incompatible_runtime' })

      // CLI guard also refuses --readonly against a connected runtime lacking the capability.
      const flags = new Map<string, string | boolean>([
        ['spec', 'Audit'],
        ['agent', 'claude'],
        ['readonly', true]
      ])
      const cliClient = {
        call: vi.fn(async (method: string) => {
          if (method === 'status.get') {
            return { result: { capabilities: [] } }
          }
          return { result: {} }
        })
      }
      await expect(
        ORCHESTRATION_WORKER_LAUNCH_HANDLER['orchestration worker-start']({
          flags,
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: capability preflight calls only status.get.
          client: cliClient as never,
          cwd: '/tmp',
          json: true
        })
      ).rejects.toBeInstanceOf(RuntimeClientError)
    } finally {
      h.close()
    }
  })

  it('avoids blaming a late sibling edit, clears session readonly on completion, preserves readonly on Windows brief & terminal retries, and includes readonly on ready receipts', async () => {
    const repo = initTempGitRepo()
    const { h, dispatcher, run, dispatch, task, handle } = await setupWorker(repo, true)
    try {
      // F13: Windows brief pointer reads readonly from start_options.
      const brief = buildStoredDispatchBriefPreamble({
        runtime: {
          getNestedWorkerMaxDepth: () => 2,
          getTerminalOrchestrationCliTarget: () => ({
            cliCommand: 'orca',
            runsOnNativeWindows: true
          })
        },
        db: h.db,
        dispatch: h.db.getDispatchContextById(dispatch.id)!,
        task
      })
      expect(brief).toContain('=== READ-ONLY MODE ===')
      expect(brief).not.toContain('=== SUB-DISPATCH ===')

      // F8: --retry-of combined with --terminal inherits readonly: true.
      const retryInput: { retryOf: string; terminal: string; readonly?: boolean } = {
        retryOf: dispatch.id,
        terminal: 'term_reused_1'
      }
      const retryParams = await withRetryWorkerLaunchDefaults({}, h.db, task.id, retryInput)
      expect(retryParams.readonly).toBe(true)

      // F9: A sibling worker entering the same worktree after start turns verification into shared_worktree_unverified.
      const sibling = h.db.createStartingWorkerDispatch({
        taskSpec: 'Sibling writer',
        taskRunId: run.id,
        creator: { kind: 'session', orcaSessionId: SESSION_X },
        maxDepth: 2,
        startOptions: {}
      })
      h.db.prepareStartingWorkerAuthority({
        dispatchId: sibling.dispatch.id,
        handle: 'term_sibling',
        paneKey: 'pane:sibling',
        processIncarnation: 'inc-sibling',
        worktreeId: WORKSPACE_X,
        setupState: 'not_applicable',
        effects: []
      })
      h.db.markWorkerDispatchReady(sibling.dispatch.id, [])
      writeFileSync(path.join(repo, 'sibling-edit.txt'), 'written by sibling\n', 'utf8')

      registerReadOnlyWorkerSession(SESSION_Y, true)
      expect(resolveWorkerReadOnlySessionMode(SESSION_Y, h.db)).toBe('worker-readonly')

      const response = await dispatcher.dispatch(
        orchestrationRequest(
          'orchestration.send',
          {
            from: handle,
            type: 'worker_done',
            subject: 'Done',
            body: 'Finished.',
            payload: JSON.stringify({
              taskId: task.id,
              dispatchId: dispatch.id,
              outcome: 'succeeded'
            })
          },
          { sessionId: SESSION_Y }
        )
      )
      expect(resultOf(response).readonlyVerification).toMatchObject({
        readonly: true,
        gitCheck: 'shared_worktree_unverified',
        status: 'shared_worktree_unverified'
      })

      // F7: After worker_done, session is no longer stuck in worker-readonly.
      expect(h.db.isReadOnlyWorkerSession(SESSION_Y)).toBe(false)
      expect(resolveWorkerReadOnlySessionMode(SESSION_Y, h.db)).toBeNull()

      // F5: Ready receipt includes the readonly object.
      const readonlyReceipt = {
        enabled: true as const,
        enforcement: 'session_policy_and_git_snapshot' as const,
        sessionPolicy: 'enforced' as const,
        gitSnapshot: 'enabled' as const
      }
      const minimalDb = {
        recordWorkerStage: () => undefined,
        getDispatchContextById: () => undefined,
        getWorkerDispatch: () => ({
          state: 'starting',
          stage: 'dispatch_input',
          effects: '[]',
          residual_resources: '[]'
        }),
        getWorkerTerminalResourceByOwner: () => undefined,
        markWorkerDispatchReady: () => ({
          state: 'ready',
          stage: 'ready',
          effects: '[]',
          residual_resources: '[]'
        })
      }
      const settled = await deliverAndSettleWorkerStartReadiness({
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: carried prompt settlement skips runtime delivery calls.
        runtime: {} as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal db mock for carried prompt ready receipt.
        db: minimalDb as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: readiness reads only run.id.
        run: { id: run.id } as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: readiness reads only task.id/spec.
        task: { id: task.id, spec: task.spec } as never,
        dispatchId: dispatch.id,
        dispatchDepth: 1,
        structuredSession: null,
        terminalHandle: handle,
        coordinatorHandle: ADDRESS_X,
        devMode: false,
        requestId: 'req-ready-receipt',
        agent: 'claude',
        launchedAgent: 'claude',
        startupPromptCarried: true,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: carried delivery only inspects stages.
        carriedPromptDelivery: { stages: ['turn_started'] } as never,
        setupReceipt: {
          requested: 'not_applicable',
          effective: 'not_applicable',
          source: 'existing_worktree',
          hookFound: false,
          startupPolicy: 'start-immediately',
          state: 'not_applicable'
        },
        launchReceipt: {
          requested: { agent: 'claude', model: null, effort: null },
          effective: { agent: 'claude', model: null, effort: null }
        },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: receipt echoes mode object verbatim.
        mode: { mode: 'structured', preferred: 'structured', detail: 'Chat mode' } as never,
        readonly: true,
        readonlyReceipt,
        timeoutMs: 60_000,
        readinessDeadline: 1_700_000_060_000,
        effects: [],
        terminalRevealWarning: undefined,
        onStage: () => undefined
      })
      expect(settled).toMatchObject({ state: 'ready', readonly: readonlyReceipt })
    } finally {
      h.close()
    }
  })

  it('detects cross-table settled sibling overlap, retires live readonly children on mode toggle, marks overlapping setup shared, and keeps readonly on federated failed/unknown receipts', async () => {
    const repo = initTempGitRepo()
    const h = createSessionCallerHarness(hostRef)
    try {
      vi.spyOn(h.runtime, 'showManagedTerminalWorkspace').mockResolvedValue(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: readonly snapshot reads only path/id/repoId.
        { id: WORKSPACE_X, repoId: 'repo_1', path: repo } as never
      )
      const run = h.db.createRun({
        objective: 'R2 regressions',
        coordinatorHandle: ADDRESS_X,
        coordinatorPaneKey: `session:${SESSION_X}`,
        coordinatorOrcaSessionId: SESSION_X
      })

      // R2-F2: local readonly dispatch sees a remote attachment that settled during its lifetime (and vice versa).
      const localRo = h.db.createStartingWorkerDispatch({
        taskSpec: 'Local RO',
        taskRunId: run.id,
        creator: { kind: 'session', orcaSessionId: SESSION_X },
        maxDepth: 2,
        startOptions: { readonly: true }
      })
      h.db.prepareStartingWorkerAuthority({
        dispatchId: localRo.dispatch.id,
        handle: 'term_local_ro',
        paneKey: 'pane:local-ro',
        processIncarnation: 'inc-local-ro',
        worktreeId: 'wt-cross-1',
        setupState: 'not_applicable',
        effects: []
      })
      h.db.markWorkerDispatchReady(localRo.dispatch.id, [])
      h.db.createRemoteDispatchAttachment({
        dispatchId: 'ctx_remote_sibling',
        runId: 'run_home_1',
        taskId: 'task_rs_1',
        homePeerFingerprint: 'peer-1',
        protocolVersion: 3,
        runtimeEpoch: 'ep1',
        depth: 1,
        mutationReceipt: {
          callerFingerprint: 'peer-1',
          requestId: 'req-rs-1',
          method: 'm',
          payloadHash: 'h'
        }
      })
      h.db.recordRemoteAttachmentStage({
        dispatchId: 'ctx_remote_sibling',
        stage: 'settled',
        state: 'succeeded',
        worktreeId: 'wt-cross-1',
        terminalHandle: 'term_rs'
      })
      expect(h.db.hasConcurrentWorkerInWorktree('wt-cross-1', localRo.dispatch.id)).toBe(true)

      // R2-F5: concurrent setup on a new worktree marks gitSnapshot shared_worktree_unverified.
      const setupReceipt = await finalizeLocalWorkerReadOnlyStart({
        runtime: h.runtime,
        db: h.db,
        readonly: true,
        createsWorktree: true,
        requestedWorktree: 'new-top-level',
        coordinatorWorktreeId: 'wt-other',
        worktreeId: WORKSPACE_X,
        dispatchId: localRo.dispatch.id,
        mode: 'terminal',
        agent: 'claude',
        reusesTerminal: false,
        setupOverlaps: true,
        preLaunchBaseline: undefined
      })
      expect(setupReceipt?.gitSnapshot).toBe('shared_worktree_unverified')

      // R2-F4: outgrown retirement stops a live readonly child once readOnlySession turns false.
      let stopCalled = false
      const record = {
        sessionId: SESSION_Y,
        provider: 'codex',
        permissionMode: 'ask',
        location: { kind: 'local' }
      }
      const sessions = new Map([
        [
          SESSION_Y,
          {
            child: {
              phase: 'ready',
              fence: 1,
              permissionMode: 'ask',
              readOnly: true,
              heldSends: () => []
            },
            operationalRevision: 0,
            journal: {
              cursor: () => ({ epoch: 'e', sequence: 1 }),
              physicalCursor: () => ({ epoch: 'e', sequence: 1 }),
              reads: {
                outgrownChild: async () => ({ signedOut: false, usageLimited: false }),
                input: async () => ({})
              }
            }
          }
        ]
      ])
      const retireDeps = {
        store: { getRecord: () => record, requireWritableRecord: () => record },
        agents: { definition: () => ({ id: 'codex' }) },
        adapter: {},
        logger: { warn: () => undefined },
        readOnlySession: () => false,
        toolFreeSession: () => false
      }
      const retainedWork = {
        currentWork: async () => ({ active: false }),
        childWork: () => undefined,
        childWorkOpen: () => false,
        providerHoldsDispatch: () => false
      }
      const retire = createStructuredAgentSessionOutgrownRetirement({
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: outgrown retirement reads only store, agents, adapter, logger, and readOnlySession.
        deps: retireDeps as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: session stub holds only child and journal reads.
        sessions: sessions as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: retainedWork stub reports idle child.
        retainedWork: () => retainedWork as never,
        readStopping: async () => false,
        stopOutgrownAgent: async (_sessionId: string, onlyIf?: () => boolean) => {
          stopCalled = onlyIf?.() ?? true
        }
      })
      await retire(SESSION_Y, undefined, undefined)
      expect(stopCalled).toBe(true)

      // R2-F8: federated failed & outcome_unknown receipts preserve readonly and warning.
      const server = {
        environmentId: 'env-ro',
        name: 'ro-server',
        peerFingerprint: 'fp-ro',
        pairingRevision: 1
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: federated start reads only server metadata fields.
      vi.spyOn(h.runtime, 'resolveOrchestrationWorkerServer').mockResolvedValue(server as never)
      const readonlyMeta = {
        enabled: true,
        enforcement: 'git_snapshot_only',
        sessionPolicy: 'unavailable',
        gitSnapshot: 'enabled',
        warning: 'Degraded on worker server.'
      }
      for (const remoteState of ['failed', 'outcome_unknown'] as const) {
        vi.spyOn(h.runtime, 'callOrchestrationWorkerServer').mockImplementation(
          async (_env, method, params) => {
            if (method === 'status.get') {
              return {
                runtimeId: 'rt-ro',
                capabilities: [
                  ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
                  ORCHESTRATION_FEDERATION_RUNTIME_CAPABILITY,
                  ORCHESTRATION_WORKER_READONLY_RUNTIME_CAPABILITY
                ]
              }
            }
            const dispatchId =
              typeof params === 'object' && params !== null && 'dispatchId' in params
                ? params.dispatchId
                : ''
            return {
              dispatchId,
              state: remoteState,
              failedStage: 'agent_readiness',
              lastError: 'Timed out',
              readonly: readonlyMeta,
              warning: readonlyMeta.warning
            }
          }
        )
        const rec = await startFederatedWorker({
          params: {
            spec: 'Audit remotely',
            on: 'ro-server',
            worktree: 'id:wt-1',
            agent: 'claude',
            from: 'term_coord',
            readonly: true
          },
          runtime: h.runtime,
          db: h.db,
          bindRunId: () => run.id,
          taskDeps: undefined,
          orchestrationMutation: {
            callerFingerprint: 'fp-local',
            requestId: `req-fed-${remoteState}`,
            method: 'orchestration.workerStart',
            payloadHash: `hash-${remoteState}`
          }
        })
        expect(rec).toMatchObject({
          state: remoteState,
          readonly: readonlyMeta,
          warning: expect.stringContaining('Degraded on worker server.')
        })
      }
    } finally {
      h.close()
    }
  })
})
