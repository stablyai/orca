import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { ORCHESTRATION_WORKER_START_FORK_CURRENT_RUNTIME_CAPABILITY } from '#shared/orchestration/orchestration-runtime-capabilities'
import { formatOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { isRecord } from '#shared/validation/record'
import type { RuntimeTerminalShow } from '#shared/terminal/runtime/runtime-terminal-contracts'
import type { SessionStoreEntry } from '@anthropic-ai/claude-agent-sdk'
import * as codexAppServer from '../../../../../../codex/app-server/codex-app-server-session'
import { copyCodexConversation } from '../../../../../../codex/codex-conversation-copy'
import { claudeCurrentTipForkEntryId } from '../../../../../../claude/transcripts/claude-conversation-fork-boundary'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_THREAD
} from '../../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { setStructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { resolveOrcaSessionParty } from '../../../../../orchestration/addressing/orchestration-party'
import { createOrchestrationRpcHarness } from '../../rpc-test-harness'
import { releaseStructuredWorkerSession } from '../../structured-workers/orchestration-structured-worker-session'
import {
  assertOkReceipt,
  assertRpcError,
  COORD_SESSION,
  OTHER_SESSION,
  PARENT_SESSION,
  PTY_WORKER_PANE_KEY,
  sessionCaller,
  setupForkCurrentScenario,
  SWITCHED_HOME,
  WORKSPACE_ID
} from './worker-fork-current.test-fixture'

const harness = createOrchestrationRpcHarness()
let rig: QueuedMessageTestRig | undefined
const createdSessionIds: string[] = []

afterEach(async () => {
  for (const sessionId of createdSessionIds.splice(0)) {
    releaseStructuredWorkerSession(sessionId, { forgetStructuredSessionMail: () => {} })
  }
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  rig = undefined
  harness.cleanup()
  vi.restoreAllMocks()
})

const scenario = (options?: Parameters<typeof setupForkCurrentScenario>[1]) =>
  setupForkCurrentScenario(
    {
      harness,
      createdSessionIds,
      onRig: (current) => {
        rig = current
      }
    },
    options
  )

describe('orchestration worker-start --fork-current', () => {
  it('forks the calling worker session into a distinct child helper and reports back with the coordinator idle', async () => {
    const s = await scenario({ withSwitchedHome: true })
    // Simulate an active in-progress turn on the parent worker when it invokes --fork-current.
    s.current.providerEvents().appendLifecycleBatch!(
      'parent-active-turn',
      [
        {
          kind: 'item',
          identity: {
            provider: 'codex',
            threadId: HOST_TEST_THREAD,
            turnId: 'parent-turn-active',
            ordinal: 0
          },
          body: {
            kind: 'turn',
            turnId: 'parent-turn-active',
            userItemId: 'orca:parent-prompt',
            state: 'running',
            startedAt: 1_700_000_000_000
          },
          turnScope: AGENT_JOURNAL_THREAD_SCOPE
        }
      ],
      { lifecycle: true }
    )
    await s.current.host.flushStreamedEvents(PARENT_SESSION)

    const started = await s.dispatchRpc(
      'orchestration.workerStart',
      {
        from: s.parentCaller.address,
        agent: 'codex',
        worktree: 'current',
        forkCurrent: true,
        spec: 'Use the trace to reproduce the failure and report the smallest failing input.'
      },
      { orchestrationCaller: s.parentCaller, orchestrationRequestId: 'req-fork-happy' }
    )
    const receipt = assertOkReceipt(started)
    expect(receipt, JSON.stringify(receipt)).toMatchObject({ state: 'ready' })
    expect(receipt.runId).toBe(s.run.id)
    expect(receipt.dispatchId).not.toBe(s.parentDispatch.id)
    expect(receipt.taskId).not.toBe(s.parentTask.id)
    expect(receipt.mode).toMatchObject({ mode: 'structured' })

    // Source was resolved strictly from parent's active Dispatch with its active Codex home.
    expect(s.copyCalls).toHaveLength(1)
    expect(s.copyCalls[0]).toMatchObject({
      providerSessionId: HOST_TEST_THREAD,
      sourceSessionId: PARENT_SESSION,
      accountHome: SWITCHED_HOME,
      checkpoint: undefined
    })

    const childSessionId = s.copyCalls[0]!.targetSessionId!
    expect(childSessionId).toBeTruthy()
    expect(childSessionId).not.toBe(PARENT_SESSION)
    createdSessionIds.push(childSessionId)

    // Child record inherits provider context, workspace, account home, launch args, and options.
    const childRecord = s.current.store.getRecord(childSessionId)
    expect(childRecord).not.toBeNull()
    expect(childRecord?.provider).toBe('codex')
    expect(childRecord?.location).toEqual(HOST_TEST_LOCATION)
    expect(childRecord?.accountHome).toEqual(SWITCHED_HOME)
    expect(childRecord?.launchArgs).toEqual(['--profile', 'work-profile'])
    expect(childRecord?.options).toMatchObject({ model: 'gpt-5.4', effort: 'high' })
    expect(childRecord?.providerHandleChain.at(-1)?.handle.nativeId).toBe('forked-thread-1')
    expect(childRecord?.forkedFrom?.sessionId).toBe(PARENT_SESSION)

    // Parent record remains completely untouched.
    const parentRecord = s.current.store.getRecord(PARENT_SESSION)
    expect(parentRecord?.providerHandleChain.at(-1)?.handle.nativeId).toBe(HOST_TEST_THREAD)

    // Child Task & Dispatch sit under the parent worker's lineage.
    const childTaskId = String(receipt.taskId)
    const childDispatchId = String(receipt.dispatchId)
    const childTask = s.db.tasks.getTask(childTaskId)
    const childDispatch = s.db.dispatches.getDispatchContextById(childDispatchId)
    expect(childTask?.run_id).toBe(s.run.id)
    expect(childTask?.parent_id).toBe(s.parentTask.id)
    expect(childDispatch?.creator_dispatch_id).toBe(s.parentDispatch.id)
    expect(childDispatch?.depth).toBe(2)

    // Child reports worker_done directly to parent worker's mailbox; coordinator stays idle.
    const childCaller = sessionCaller(testOrcaSessionId(childSessionId))
    const doneReply = await s.dispatchRpc(
      'orchestration.send',
      {
        from: childCaller.address,
        type: 'worker_done',
        subject: 'Smallest failing input found',
        body: 'Input "[[[" triggers the parser loop.',
        payload: JSON.stringify({
          taskId: childTaskId,
          dispatchId: childDispatchId,
          outcome: 'succeeded'
        })
      },
      { orchestrationCaller: childCaller, orchestrationRequestId: 'req-child-done' }
    )
    expect(doneReply.ok).toBe(true)

    const parentMail = s.db.inbox.getAllMessagesForHandle(`dispatch:${s.parentDispatch.id}`)
    const coordMail = s.db.inbox.getAllMessagesForHandle(`run:${s.run.id}`)
    expect(
      parentMail.some(
        (m) => m.type === 'worker_done' && m.subject === 'Smallest failing input found'
      )
    ).toBe(true)
    expect(coordMail).toHaveLength(0)
  })

  it('defaults --agent to the calling worker provider when omitted with --fork-current', async () => {
    const s = await scenario()
    const started = await s.dispatchRpc(
      'orchestration.workerStart',
      {
        from: s.parentCaller.address,
        worktree: 'current',
        forkCurrent: true,
        spec: 'Check hypothesis B'
      },
      { orchestrationCaller: s.parentCaller }
    )
    const receipt = assertOkReceipt(started)
    expect(receipt, JSON.stringify(receipt)).toMatchObject({ state: 'ready' })
    expect(s.copyCalls).toHaveLength(1)
    if (s.copyCalls[0]?.targetSessionId) {
      createdSessionIds.push(s.copyCalls[0].targetSessionId)
    }
    expect(s.current.store.getRecord(s.copyCalls[0]!.targetSessionId!)?.provider).toBe('codex')
  })

  it('rejects permission and flag violations with effectsApplied: false and zero side effects', async () => {
    const s = await scenario()
    const tasksBefore = s.db.tasks.listTasks({ runId: s.run.id }).length

    // 1. Worker passing --terminal without --fork-current is STILL rejected.
    const withTerminalOnly = assertRpcError(
      await s.dispatchRpc(
        'orchestration.workerStart',
        {
          from: s.parentCaller.address,
          terminal: formatOrcaSessionAddress(OTHER_SESSION),
          spec: 'Attach arbitrary terminal'
        },
        { orchestrationCaller: s.parentCaller }
      )
    )
    expect(withTerminalOnly.code).toBe('invalid_argument')
    expect(withTerminalOnly.data).toMatchObject({ effectsApplied: false })

    // 2. Worker passing --terminal WITH --fork-current is rejected.
    const withTerminalFork = assertRpcError(
      await s.dispatchRpc(
        'orchestration.workerStart',
        {
          from: s.parentCaller.address,
          terminal: formatOrcaSessionAddress(OTHER_SESSION),
          forkCurrent: true,
          spec: 'Fork plus terminal'
        },
        { orchestrationCaller: s.parentCaller }
      )
    )
    expect(withTerminalFork.code).toBe('invalid_argument')
    expect(withTerminalFork.data).toMatchObject({ effectsApplied: false })

    // 3. Worker passing --on WITH --fork-current is rejected.
    const withOnFork = assertRpcError(
      await s.dispatchRpc(
        'orchestration.workerStart',
        {
          from: s.parentCaller.address,
          on: 'remote-server',
          forkCurrent: true,
          spec: 'Fork on remote server'
        },
        { orchestrationCaller: s.parentCaller }
      )
    )
    expect(withOnFork.code).toBe('invalid_argument')
    expect(withOnFork.data).toMatchObject({ effectsApplied: false })

    // 4. Coordinator (not an active worker) passing --fork-current is rejected.
    const fromCoordinator = assertRpcError(
      await s.dispatchRpc(
        'orchestration.workerStart',
        {
          from: s.coordCaller.address,
          agent: 'codex',
          worktree: 'current',
          forkCurrent: true,
          spec: 'Coordinator cannot fork-current'
        },
        { orchestrationCaller: s.coordCaller }
      )
    )
    expect(fromCoordinator.code).toBe('invalid_argument')
    expect(fromCoordinator.data).toMatchObject({ effectsApplied: false })

    // 5. Unbound non-worker caller passing --spec --fork-current creates NO Run.
    const runsBefore = s.db.runs.listRuns().runs.length
    const fromUnbound = assertRpcError(
      await s.dispatchRpc(
        'orchestration.workerStart',
        {
          from: s.otherCaller.address,
          agent: 'codex',
          worktree: 'current',
          forkCurrent: true,
          spec: 'Non-worker cannot fork-current'
        },
        { orchestrationCaller: s.otherCaller }
      )
    )
    expect(fromUnbound.code).toBe('invalid_argument')
    expect(fromUnbound.data).toMatchObject({ effectsApplied: false })
    expect(s.db.runs.listRuns().runs).toHaveLength(runsBefore)

    // 6. Mismatched --agent is rejected.
    const mismatchedAgent = assertRpcError(
      await s.dispatchRpc(
        'orchestration.workerStart',
        {
          from: s.parentCaller.address,
          agent: 'claude',
          worktree: 'current',
          forkCurrent: true,
          spec: 'Wrong provider'
        },
        { orchestrationCaller: s.parentCaller }
      )
    )
    expect(mismatchedAgent.code).toBe('invalid_argument')
    expect(mismatchedAgent.data).toMatchObject({ effectsApplied: false })

    // 7. Non-current --worktree (new-child and other selector) is rejected.
    for (const worktree of ['new-child', 'new-top-level', 'id:other::worktree']) {
      const badWorktree = assertRpcError(
        await s.dispatchRpc(
          'orchestration.workerStart',
          {
            from: s.parentCaller.address,
            agent: 'codex',
            worktree,
            forkCurrent: true,
            spec: 'Different workspace'
          },
          { orchestrationCaller: s.parentCaller }
        )
      )
      expect(badWorktree.code).toBe('invalid_argument')
      expect(badWorktree.data).toMatchObject({ effectsApplied: false })
    }

    expect(s.copyCalls).toHaveLength(0)
    expect(s.db.tasks.listTasks({ runId: s.run.id })).toHaveLength(tasksBefore)
  })

  it('fails closed with effectsApplied: false when native fork is unavailable (PTY worker, portable-only provider, or missing thread ID)', async () => {
    // 1. Portable-only provider (pi) lacks native provider forking.
    const piScenario = await scenario({ parentProvider: 'pi' })
    const piTasksBefore = piScenario.db.tasks.listTasks({ runId: piScenario.run.id }).length
    const piError = assertRpcError(
      await piScenario.dispatchRpc(
        'orchestration.workerStart',
        {
          from: piScenario.parentCaller.address,
          agent: 'pi',
          worktree: 'current',
          forkCurrent: true,
          spec: 'Try portable-only fork'
        },
        { orchestrationCaller: piScenario.parentCaller }
      )
    )
    expect(piError.code).toBe('capability_unsupported')
    expect(piError.data).toMatchObject({ effectsApplied: false })
    expect(piScenario.copyCalls).toHaveLength(0)
    expect(piScenario.db.tasks.listTasks({ runId: piScenario.run.id })).toHaveLength(piTasksBefore)

    setStructuredAgentSessionHost(null)
    await rig?.dispose()
    rig = undefined
    harness.cleanup()

    // 2. Missing / uninitialized provider thread ID.
    const emptyThreadScenario = await scenario({ withProviderHandle: false })
    const emptyTasksBefore = emptyThreadScenario.db.tasks.listTasks({
      runId: emptyThreadScenario.run.id
    }).length
    const emptyError = assertRpcError(
      await emptyThreadScenario.dispatchRpc(
        'orchestration.workerStart',
        {
          from: emptyThreadScenario.parentCaller.address,
          agent: 'codex',
          worktree: 'current',
          forkCurrent: true,
          spec: 'No provider thread yet'
        },
        { orchestrationCaller: emptyThreadScenario.parentCaller }
      )
    )
    expect(emptyError.code).toBe('capability_unsupported')
    expect(emptyError.data).toMatchObject({ effectsApplied: false })
    expect(emptyThreadScenario.copyCalls).toHaveLength(0)
    expect(
      emptyThreadScenario.db.tasks.listTasks({ runId: emptyThreadScenario.run.id })
    ).toHaveLength(emptyTasksBefore)

    // 3. PTY-only terminal worker (no structured session).
    vi.spyOn(emptyThreadScenario.runtime.parts.records, 'getTerminalPaneKey').mockImplementation(
      (handle) => (handle === 'term_pty_worker' ? PTY_WORKER_PANE_KEY : null)
    )
    const ptyShown: RuntimeTerminalShow = {
      handle: 'term_pty_worker',
      ptyId: 'pty-1',
      worktreeId: WORKSPACE_ID,
      worktreePath: '/work/project',
      branch: 'main',
      tabId: 'tab_pty_worker',
      leafId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      title: 'pty worker',
      connected: true,
      writable: true,
      lastOutputAt: null,
      preview: '',
      paneRuntimeId: 1,
      rendererGraphEpoch: 1
    }
    vi.spyOn(emptyThreadScenario.runtime.parts.queries, 'showTerminal').mockResolvedValue(ptyShown)
    const ptyTask = emptyThreadScenario.db.tasks.createTask({
      spec: 'PTY parent work',
      runId: emptyThreadScenario.run.id
    })
    const ptyStarted = emptyThreadScenario.db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'session', orcaSessionId: COORD_SESSION },
      maxDepth: 3,
      taskId: ptyTask.id,
      startOptions: { agent: 'codex' }
    })
    emptyThreadScenario.db.workerAuthority.prepareStartingWorkerAuthority({
      dispatchId: ptyStarted.dispatch.id,
      handle: 'term_pty_worker',
      paneKey: PTY_WORKER_PANE_KEY,
      processIncarnation: 'runtime_test:term_pty_worker:1',
      worktreeId: WORKSPACE_ID,
      effects: [],
      setupState: 'not_applicable'
    })
    emptyThreadScenario.db.workerDispatches.markWorkerDispatchReady(ptyStarted.dispatch.id)
    const tasksBeforePty = emptyThreadScenario.db.tasks.listTasks({
      runId: emptyThreadScenario.run.id
    }).length
    const ptyError = assertRpcError(
      await emptyThreadScenario.dispatchRpc('orchestration.workerStart', {
        from: 'term_pty_worker',
        agent: 'codex',
        worktree: 'current',
        forkCurrent: true,
        spec: 'PTY cannot natively fork'
      })
    )
    expect(ptyError.code).toBe('invalid_argument')
    expect(ptyError.data).toMatchObject({ effectsApplied: false })
    expect(
      emptyThreadScenario.db.tasks.listTasks({ runId: emptyThreadScenario.run.id })
    ).toHaveLength(tasksBeforePty)
  })

  it('enforces nesting depth limits, inherits permission caps, and cascades parent worker-stop', async () => {
    // 1. Depth cap reached: parent is at depth 1 and maxDepth is 1 -> refused with zero fork calls.
    const capped = await scenario({ maxDepth: 1 })
    const tasksBefore = capped.db.tasks.listTasks({ runId: capped.run.id }).length
    const depthError = assertRpcError(
      await capped.dispatchRpc(
        'orchestration.workerStart',
        {
          from: capped.parentCaller.address,
          agent: 'codex',
          worktree: 'current',
          forkCurrent: true,
          spec: 'Exceeds max depth'
        },
        { orchestrationCaller: capped.parentCaller }
      )
    )
    expect(depthError.code).toBe('nested_worker_depth_exceeded')
    expect(capped.copyCalls).toHaveLength(0)
    expect(capped.db.tasks.listTasks({ runId: capped.run.id })).toHaveLength(tasksBefore)

    setStructuredAgentSessionHost(null)
    await rig?.dispose()
    rig = undefined
    harness.cleanup()

    // 2. Parent running in 'ask' under global 'full-access' keeps child capped at 'ask'.
    const askParent = await scenario({
      parentPermission: 'ask',
      globalPermission: 'full-access',
      maxDepth: 3
    })
    const started = assertOkReceipt(
      await askParent.dispatchRpc(
        'orchestration.workerStart',
        {
          from: askParent.parentCaller.address,
          agent: 'codex',
          worktree: 'current',
          forkCurrent: true,
          spec: 'Must stay capped at ask'
        },
        { orchestrationCaller: askParent.parentCaller }
      )
    )
    const childSessionId = askParent.copyCalls[0]!.targetSessionId!
    createdSessionIds.push(childSessionId)
    expect(askParent.current.store.getRecord(childSessionId)?.permissionMode).toBe('ask')

    // 3. Stopping parent worker stops its forked child helper too.
    const childDispatchId = String(started.dispatchId)
    const stopped = await askParent.dispatchRpc(
      'orchestration.workerStop',
      { dispatch: askParent.parentDispatch.id },
      { orchestrationCaller: askParent.coordCaller }
    )
    expect(stopped.ok).toBe(true)
    const childWorker = askParent.db.workerDispatches.getWorkerDispatch(childDispatchId)
    expect(childWorker?.state).toBe('stopped')
  })

  it('recovers interrupted launches idempotently without creating duplicate child sessions, Tasks, or Dispatches', async () => {
    const s = await scenario({ copyDelayMs: 25 })
    const requestId = 'req-fork-idempotent-1'
    const params = {
      from: s.parentCaller.address,
      agent: 'codex',
      worktree: 'current',
      forkCurrent: true,
      spec: 'Reproduce once only'
    }

    // Concurrent in-flight calls with the same requestId share one fork and one Dispatch.
    const [first, second] = await Promise.all([
      s.dispatchRpc('orchestration.workerStart', params, {
        orchestrationCaller: s.parentCaller,
        orchestrationRequestId: requestId
      }),
      s.dispatchRpc('orchestration.workerStart', params, {
        orchestrationCaller: s.parentCaller,
        orchestrationRequestId: requestId
      })
    ])
    const firstReceipt = assertOkReceipt(first)
    const secondReceipt = assertOkReceipt(second)
    expect(firstReceipt, JSON.stringify(firstReceipt)).toMatchObject({ state: 'ready' })
    expect(secondReceipt.dispatchId).toBe(firstReceipt.dispatchId)
    expect(secondReceipt.taskId).toBe(firstReceipt.taskId)
    expect(secondReceipt.mutation).toMatchObject({ requestId, replayed: true })
    expect(s.copyCalls).toHaveLength(1)
    if (s.copyCalls[0]?.targetSessionId) {
      createdSessionIds.push(s.copyCalls[0].targetSessionId)
    }

    // Post-completion retry with the same requestId replays without calling copyConversation again.
    const third = assertOkReceipt(
      await s.dispatchRpc('orchestration.workerStart', params, {
        orchestrationCaller: s.parentCaller,
        orchestrationRequestId: requestId
      })
    )
    expect(third.dispatchId).toBe(firstReceipt.dispatchId)
    expect(third.mutation).toMatchObject({ requestId, replayed: true })
    expect(s.copyCalls).toHaveLength(1)

    // Restart-interrupted pending receipt refuses duplicate creation and names recovery command.
    const interruptedRequestId = 'req-fork-interrupted-restart'
    const interruptedParams = { ...params, spec: 'Interrupted mid-launch' }
    const callerFingerprint = s.db.mutationReceipts.getOrCreateLocalMutationCallerFingerprint()
    const startedInterrupted = s.db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'session', orcaSessionId: PARENT_SESSION },
      maxDepth: 3,
      taskSpec: interruptedParams.spec,
      taskParentId: s.parentTask.id,
      taskRunId: s.run.id,
      startOptions: { forkCurrent: true },
      runtimeEpoch: 'earlier-runtime-epoch'
    })
    const { hashCanonical, replayStableCallerParams } =
      await import('../../../../orchestration/mutations/orchestration-mutation-receipt')
    const parentParty = resolveOrcaSessionParty(PARENT_SESSION, s.db)
    const payloadHash = hashCanonical({
      method: 'orchestration.workerStart',
      params: replayStableCallerParams(
        s.runtime,
        { ...interruptedParams, from: parentParty.address },
        { ...parentParty, sessionId: PARENT_SESSION, workspaceId: WORKSPACE_ID },
        'orchestration.workerStart'
      )
    })
    s.db.db
      .prepare(
        `INSERT INTO mutation_receipts (caller_fingerprint, request_id, method, payload_hash, state, receipt)
         VALUES (?, ?, 'orchestration.workerStart', ?, 'pending', ?)`
      )
      .run(
        callerFingerprint,
        interruptedRequestId,
        payloadHash,
        JSON.stringify({
          accepted: {
            taskId: startedInterrupted.task.id,
            dispatchId: startedInterrupted.dispatch.id
          }
        })
      )
    const tasksBeforeRestartRetry = s.db.tasks.listTasks({ runId: s.run.id }).length
    const restartedError = assertRpcError(
      await s.dispatchRpc('orchestration.workerStart', interruptedParams, {
        orchestrationCaller: s.parentCaller,
        orchestrationRequestId: interruptedRequestId
      })
    )
    expect(restartedError.code).toBe('operation_unknown')
    expect(restartedError.data).toMatchObject({
      requestId: interruptedRequestId,
      dispatchId: startedInterrupted.dispatch.id,
      recoveryCommand: `orca orchestration worker-show --dispatch ${startedInterrupted.dispatch.id} --json`
    })
    expect(s.copyCalls).toHaveLength(1)
    expect(s.db.tasks.listTasks({ runId: s.run.id })).toHaveLength(tasksBeforeRestartRetry)
  })
})

describe('live tip fork provider support', () => {
  it('copyCodexConversation forks an active Codex thread at tip when checkpoint is omitted', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-codex-tip-fork-'))
    onTestFinished(() => rm(root, { recursive: true, force: true }))
    const homePath = join(root, 'codex-home')
    const rolloutPath = join(
      homePath,
      'sessions',
      '2026',
      '12',
      '08',
      `rollout-2026-12-08T10-00-00-${HOST_TEST_THREAD}.jsonl`
    )
    await mkdir(dirname(rolloutPath), { recursive: true })
    await writeFile(
      rolloutPath,
      '{"type":"event_msg","payload":{"type":"task_started","turn_id":"active-turn"}}\n'
    )
    const forkRequests: Record<string, unknown>[] = []
    vi.spyOn(codexAppServer, 'runCodexAppServerSession').mockImplementation(
      async ({ env }, run) => {
        expect(env?.CODEX_HOME).toBe(homePath)
        return run({
          notify: () => {},
          request: async (method, reqParams) => {
            if (method === 'thread/read') {
              return { thread: { id: HOST_TEST_THREAD, historyMode: 'paginated' } }
            }
            if (method === 'thread/fork') {
              forkRequests.push(isRecord(reqParams) ? reqParams : {})
              const childId = 'codex-tip-fork-child'
              await copyFile(
                rolloutPath,
                join(dirname(rolloutPath), `rollout-2026-12-08T10-00-00-${childId}.jsonl`)
              )
              return { thread: { id: childId } }
            }
            throw new Error(`unexpected method ${method}`)
          }
        })
      }
    )

    const current = await createQueuedMessageTestRig({
      sessionId: PARENT_SESSION,
      attach: {
        accountHome: { variable: 'CODEX_HOME', path: homePath },
        options: { model: 'gpt-5.4' }
      },
      hostDeps: { resolveWorkspacePath: async () => root }
    })
    rig = current
    const record = current.store.requireWritableRecord(PARENT_SESSION)
    const copied = await copyCodexConversation(
      {
        record,
        identity: {
          sessionId: PARENT_SESSION,
          workspaceId: record.location.workspaceId,
          hostId: record.location.executionHostId,
          agent: 'codex',
          providerHandle: record.providerHandleChain.at(-1)?.handle ?? null
        },
        targetSessionId: randomUUID(),
        providerSessionId: HOST_TEST_THREAD,
        accountHome: record.accountHome
      },
      {
        resolveWorkspacePath: async () => root,
        resolveCommand: () => ({ command: process.execPath, prefixArgs: [] }),
        resolveLaunchArgs: () => []
      }
    )
    expect(copied.sessionId).toBe('codex-tip-fork-child')
    expect(forkRequests).toHaveLength(1)
    expect(forkRequests[0]).toMatchObject({
      threadId: HOST_TEST_THREAD,
      excludeTurns: true,
      threadSource: 'user'
    })
    expect(forkRequests[0]).not.toHaveProperty('lastTurnId')
    expect(forkRequests[0]).not.toHaveProperty('beforeTurnId')
  })

  it('claudeCurrentTipForkEntryId preserves earlier tool observations and trims an in-flight unpaired tool_use', () => {
    const entries: SessionStoreEntry[] = [
      {
        type: 'user',
        uuid: 'u-1',
        parentUuid: null,
        sessionId: 'claude-sess-1',
        message: { role: 'user', content: 'Trace the bug' }
      },
      {
        type: 'assistant',
        uuid: 'a-1',
        parentUuid: 'u-1',
        sessionId: 'claude-sess-1',
        message: {
          role: 'assistant',
          content: [{ type: 'tool_use', id: 'tool-read-1', name: 'Read', input: {} }]
        }
      },
      {
        type: 'user',
        uuid: 'u-2',
        parentUuid: 'a-1',
        sessionId: 'claude-sess-1',
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'tool-read-1', content: 'buggy line 42' }]
        }
      },
      {
        type: 'assistant',
        uuid: 'a-2',
        parentUuid: 'u-2',
        sessionId: 'claude-sess-1',
        message: {
          role: 'assistant',
          content: [{ type: 'tool_use', id: 'tool-fork-2', name: 'Bash', input: {} }]
        }
      }
    ]
    // Unpaired in-flight Bash tool_use (a-2) is trimmed while u-2 (Read tool_result) is preserved.
    expect(claudeCurrentTipForkEntryId(entries)).toBe('u-2')
  })
})

it('advertises orchestration.worker-start-fork-current.v1 capability', () => {
  expect(ORCHESTRATION_WORKER_START_FORK_CURRENT_RUNTIME_CAPABILITY).toBe(
    'orchestration.worker-start-fork-current.v1'
  )
})
