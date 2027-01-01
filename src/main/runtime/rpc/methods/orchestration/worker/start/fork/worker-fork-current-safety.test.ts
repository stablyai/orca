import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { refuse } from '#shared/agent-session/failures/agent-session-wire-refusals'
import { setStructuredAgentSessionHost } from '../../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { QueuedMessageTestRig } from '../../../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { createOrchestrationRpcHarness } from '../../../rpc-test-harness'
import { releaseStructuredWorkerSession } from '../../../structured-workers/orchestration-structured-worker-session'
import { createForkedStructuredWorkerSession } from '../../../structured-workers/orchestration-forked-worker-session'
import {
  assertOkReceipt,
  assertRpcError,
  PARENT_SESSION,
  setupForkCurrentScenario,
  WORKSPACE_ID
} from '../worker-fork-current.test-fixture'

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

describe('worker-start --fork-current security, retry, rewind, and cleanup safety', () => {
  it('blocks unbound callers declaring another worker handle (CWE-862) and mismatched bound callers', async () => {
    const s = await scenario()
    const tasksBefore = s.db.tasks.listTasks({ runId: s.run.id }).length

    // 1. Unbound RPC call (no orchestrationCaller) declaring dispatch:<active-worker>, worker handle, or session address.
    for (const declaredFrom of [
      `dispatch:${s.parentDispatch.id}`,
      s.parentHandle,
      s.parentCaller.address
    ]) {
      const refused = assertRpcError(
        await s.dispatchRpc('orchestration.workerStart', {
          from: declaredFrom,
          agent: 'codex',
          worktree: 'current',
          forkCurrent: true,
          spec: 'Attempt unauthorized fork'
        })
      )
      expect(['invalid_argument', 'permission_denied', 'consumer_fenced']).toContain(refused.code)
      expect(refused.data).toMatchObject({ effectsApplied: false })
    }

    // 2. Bound worker caller passing a mismatched --from handle is refused.
    const mismatched = assertRpcError(
      await s.dispatchRpc(
        'orchestration.workerStart',
        {
          from: s.otherCaller.address,
          agent: 'codex',
          worktree: 'current',
          forkCurrent: true,
          spec: 'Mismatched from'
        },
        { orchestrationCaller: s.parentCaller }
      )
    )
    expect(mismatched.code).toBe('consumer_fenced')
    expect(mismatched.data).toMatchObject({ effectsApplied: false })

    expect(s.copyCalls).toHaveLength(0)
    expect(s.db.tasks.listTasks({ runId: s.run.id })).toHaveLength(tasksBefore)
  })

  it('restores fork intent on explicit --retry-of for the active worker and fails closed for non-workers', async () => {
    const s = await scenario()
    const initial = assertOkReceipt(
      await s.dispatchRpc(
        'orchestration.workerStart',
        {
          from: s.parentCaller.address,
          agent: 'codex',
          worktree: 'current',
          forkCurrent: true,
          spec: 'Investigate edge case'
        },
        { orchestrationCaller: s.parentCaller }
      )
    )
    expect(initial, JSON.stringify(initial)).toMatchObject({ state: 'ready' })
    const initialDispatchId = String(initial.dispatchId)
    const initialTaskId = String(initial.taskId)
    if (s.copyCalls[0]?.targetSessionId) {
      createdSessionIds.push(s.copyCalls[0].targetSessionId)
    }

    // Stop the initial forked child so it can be explicitly retried.
    const stopped = await s.dispatchRpc(
      'orchestration.workerStop',
      { dispatch: initialDispatchId },
      { orchestrationCaller: s.coordCaller }
    )
    expect(stopped.ok).toBe(true)

    // 1. Coordinator calling --retry-of WITHOUT --fork-current must FAIL CLOSED (no silent unforked worker).
    const coordRetry = assertRpcError(
      await s.dispatchRpc(
        'orchestration.workerStart',
        {
          from: s.coordCaller.address,
          task: initialTaskId,
          retryOf: initialDispatchId
        },
        { orchestrationCaller: s.coordCaller }
      )
    )
    expect(coordRetry.code).toBe('invalid_argument')
    expect(coordRetry.data).toMatchObject({ effectsApplied: false })
    expect(s.copyCalls).toHaveLength(1)

    // 2. Active parent worker calling --retry-of WITHOUT --fork-current restores fork intent and forks live.
    const workerRetry = assertOkReceipt(
      await s.dispatchRpc(
        'orchestration.workerStart',
        {
          from: s.parentCaller.address,
          task: initialTaskId,
          retryOf: initialDispatchId
        },
        { orchestrationCaller: s.parentCaller }
      )
    )
    expect(workerRetry, JSON.stringify(workerRetry)).toMatchObject({ state: 'ready' })
    expect(workerRetry.dispatchId).not.toBe(initialDispatchId)
    expect(s.copyCalls).toHaveLength(2)
    expect(s.copyCalls[1]?.sourceSessionId).toBe(PARENT_SESSION)
    if (s.copyCalls[1]?.targetSessionId) {
      createdSessionIds.push(s.copyCalls[1].targetSessionId)
    }
  })

  it.each(['prepared', 'provider-succeeded'] as const)(
    'rechecks rewind %s state at the copy boundary and refuses without copying',
    async (rewindPhase) => {
      const s = await scenario()
      const record = s.current.store.requireWritableRecord(PARENT_SESSION)
      record.rewind = {
        operationId: 'rewind-op-1',
        callerKey: 'client-1',
        itemId: 'item-1',
        expectedEpoch: 'epoch-1',
        phase: rewindPhase
      }
      await expect(
        createForkedStructuredWorkerSession({
          runtime: s.runtime,
          worktreeId: WORKSPACE_ID,
          dispatchId: 'ctx_rewind_race',
          source: {
            sourceSessionId: PARENT_SESSION,
            provider: 'codex',
            workspaceId: WORKSPACE_ID,
            providerSessionId: '019fd532-7c11-7a90-b6de-4e1a2c3d5f60',
            accountHome: record.accountHome
          },
          parentPermission: undefined,
          effects: [],
          person: 'owner'
        })
      ).rejects.toMatchObject({
        code: 'capability_unsupported',
        data: { effectsApplied: false, reason: 'context_transition_pending' }
      })
      expect(s.copyCalls).toHaveLength(0)
    }
  )

  it('deletes unadopted published provider copy on definitive create refusal and preserves it on unknown commit outcome', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'orca-fork-unadopted-copy-'))
    onTestFinished(() => rm(tempDir, { recursive: true, force: true }))
    const definitiveFile = join(tempDir, 'fork-definitive.jsonl')
    const unknownFile = join(tempDir, 'fork-unknown.jsonl')
    const thrownFile = join(tempDir, 'fork-thrown.jsonl')
    const files = [definitiveFile, unknownFile, thrownFile]
    let fileIndex = 0

    const s = await scenario({
      copyConversation: async () => {
        const filePath = files[fileIndex]!
        fileIndex += 1
        await writeFile(filePath, '{"type":"user","uuid":"u1"}\n')
        return { sessionId: `copied-session-${fileIndex}`, filePath }
      }
    })
    const parentRecord = s.current.store.requireWritableRecord(PARENT_SESSION)
    const baseSource = {
      sourceSessionId: PARENT_SESSION,
      provider: 'codex' as const,
      workspaceId: WORKSPACE_ID,
      providerSessionId: '019fd532-7c11-7a90-b6de-4e1a2c3d5f60',
      accountHome: parentRecord.accountHome
    }

    // 1. Definitive refusal deletes the unadopted transcript file.
    const createSpy = vi.spyOn(s.current.host, 'create').mockResolvedValueOnce({
      ok: false,
      refusal: refuse(
        'structured_agent_session_unsupported',
        { reason: 'hostUnsupported' },
        'Host unsupported.'
      )
    })
    await expect(
      createForkedStructuredWorkerSession({
        runtime: s.runtime,
        worktreeId: WORKSPACE_ID,
        dispatchId: 'ctx_definitive_refusal',
        source: baseSource,
        parentPermission: undefined,
        effects: [],
        person: 'owner'
      })
    ).rejects.toMatchObject({ code: 'agent_unconfigured' })
    expect(existsSync(definitiveFile)).toBe(false)

    // 2. Unknown commit outcome preserves the possibly adopted transcript file.
    createSpy.mockResolvedValueOnce({
      ok: false,
      refusal: refuse(
        'agent_session_operation_unknown',
        { reason: 'tabUnconfirmed' },
        'Commit outcome unknown.'
      )
    })
    await expect(
      createForkedStructuredWorkerSession({
        runtime: s.runtime,
        worktreeId: WORKSPACE_ID,
        dispatchId: 'ctx_unknown_outcome',
        source: baseSource,
        parentPermission: undefined,
        effects: [],
        person: 'owner'
      })
    ).rejects.toMatchObject({ code: 'agent_unconfigured' })
    expect(existsSync(unknownFile)).toBe(true)

    // 3. Thrown commit preserves the possibly adopted transcript file.
    createSpy.mockRejectedValueOnce(new Error('transient store failure'))
    await expect(
      createForkedStructuredWorkerSession({
        runtime: s.runtime,
        worktreeId: WORKSPACE_ID,
        dispatchId: 'ctx_thrown_outcome',
        source: baseSource,
        parentPermission: undefined,
        effects: [],
        person: 'owner'
      })
    ).rejects.toThrow('transient store failure')
    expect(existsSync(thrownFile)).toBe(true)
  })

  it('carries a Claude System source worker configDir (null vs explicit) onto the forked child record', async () => {
    const s = await scenario()
    const parentRecord = s.current.store.requireWritableRecord(PARENT_SESSION)
    const systemHome = { variable: 'CLAUDE_CONFIG_DIR', path: '/fixture/claude-system' } as const
    const createdNull = await createForkedStructuredWorkerSession({
      runtime: s.runtime,
      worktreeId: WORKSPACE_ID,
      dispatchId: 'ctx_claude_sys_null',
      source: {
        sourceSessionId: PARENT_SESSION,
        provider: 'codex',
        workspaceId: WORKSPACE_ID,
        providerSessionId: '019fd532-7c11-7a90-b6de-4e1a2c3d5f60',
        accountHome: parentRecord.accountHome,
        pinnedAccountId: null,
        pinnedConfigDir: null
      },
      parentPermission: undefined,
      effects: [],
      person: 'owner'
    })
    createdSessionIds.push(createdNull.identity.sessionId)
    expect(s.current.store.getRecord(createdNull.identity.sessionId)?.forkedFrom).toMatchObject({
      pinnedAccountHome: true,
      pinnedAccountId: null,
      pinnedConfigDir: null
    })

    const createdCustom = await createForkedStructuredWorkerSession({
      runtime: s.runtime,
      worktreeId: WORKSPACE_ID,
      dispatchId: 'ctx_claude_sys_custom',
      source: {
        sourceSessionId: PARENT_SESSION,
        provider: 'codex',
        workspaceId: WORKSPACE_ID,
        providerSessionId: '019fd532-7c11-7a90-b6de-4e1a2c3d5f60',
        accountHome: parentRecord.accountHome,
        pinnedAccountId: null,
        pinnedConfigDir: systemHome.path
      },
      parentPermission: undefined,
      effects: [],
      person: 'owner'
    })
    createdSessionIds.push(createdCustom.identity.sessionId)
    expect(s.current.store.getRecord(createdCustom.identity.sessionId)?.forkedFrom).toMatchObject({
      pinnedAccountHome: true,
      pinnedAccountId: null,
      pinnedConfigDir: systemHome.path
    })
  })
})
