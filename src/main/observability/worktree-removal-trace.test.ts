import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RedactableSpan } from '../../shared/observability/redactor'
import { CLI_AGENT_CALLER_CLIENT_CAPABILITY } from '../../shared/remote-runtime/cli-agent-caller-capability'
import {
  _resetGitSpanSamplingForTests,
  startGitSpan,
  withGitSpan,
  withWorktreeSpan
} from './instrumentation'
import { setActiveSink, type TracerSink } from './tracer'
import {
  applyWorktreeRemovalSpanAttributes,
  getWorktreeRemovalOrigin,
  runWithWorktreeRemovalOrigin,
  worktreeRemovalOriginFromRpcContext,
  worktreeRemovalOriginFromWindowSender
} from './worktree-removal-trace'
import { resolveRpcCallerIdentity } from '../runtime/rpc/callers/rpc-caller-identity'
import { WORKTREE_METHODS } from '../runtime/rpc/methods/workspaces/worktree'
import { WORKTREE_ARCHIVE_METHODS } from '../runtime/rpc/methods/workspaces/worktree-archive-methods'
import { WorkspaceLifecycleQueue } from '../runtime/workspaces/lifecycle/workspace-lifecycle-queue'
import {
  drainBackgroundWorktreeRemovals,
  loadWorktreeRemovalRecords,
  resumeInterruptedWorktreeRemovals,
  retryFailedWorktreeRemoval,
  startBackgroundWorktreeRemoval
} from '../workspaces/removal/worktree-background-removal'
import {
  readWorktreeRemovalRecords,
  worktreeRemovalRecordsFile,
  type WorktreeRemovalRecord
} from '../workspaces/removal/worktree-removal-records'
import {
  failedWorktreeRemovals,
  pendingWorktreeRemovals,
  setWorktreeRemovalRecordsDirectory
} from '../workspaces/removal/worktree-removal-table'
import { deleteCheckedWorkspace } from '../workspaces/cleanup/workspace-cleanup-checked-deletion'

function isRedactableSpan(value: unknown): value is RedactableSpan {
  return typeof value === 'object' && value !== null && 'name' in value && 'attributes' in value
}

function makeTestSink(recorded: RedactableSpan[]): TracerSink {
  return {
    push(record) {
      if (isRedactableSpan(record)) {
        recorded.push(record)
      }
    },
    flush() {},
    close() {}
  }
}

describe('worktree removal attribution and tracing', () => {
  const spans: RedactableSpan[] = []
  const createdDirs: string[] = []

  beforeEach(() => {
    spans.length = 0
    _resetGitSpanSamplingForTests()
    setActiveSink(makeTestSink(spans))
  })

  afterEach(async () => {
    await drainBackgroundWorktreeRemovals()
    setWorktreeRemovalRecordsDirectory(null)
    pendingWorktreeRemovals.clear()
    failedWorktreeRemovals.clear()
    setActiveSink(null)
    vi.restoreAllMocks()
    for (const dir of createdDirs.splice(0)) {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('distinguishes IPC windows, paired desktop, mobile, web, CLI, plugin, and unknown without leaking credentials', () => {
    const winA = worktreeRemovalOriginFromWindowSender({ windowKey: 'main' })
    const winB = worktreeRemovalOriginFromWindowSender({ windowKey: 'window-2' })
    expect(winA?.client).toBe('desktop')
    expect(winB?.client).toBe('desktop')
    expect(winA?.windowId).toMatch(/^[0-9a-f]{16}$/)
    expect(winB?.windowId).toMatch(/^[0-9a-f]{16}$/)
    expect(winA?.windowId).not.toBe(winB?.windowId)

    const pairedDesktop = worktreeRemovalOriginFromRpcContext({
      caller: resolveRpcCallerIdentity({ pairedDeviceId: 'desk-1' }),
      pairedDeviceId: 'desk-1',
      callerScope: { kind: 'runtime-paired', grants: [] }
    })
    expect(pairedDesktop?.client).toBe('paired-computer')
    expect(pairedDesktop?.deviceId).toMatch(/^[0-9a-f]{16}$/)

    const mobile = worktreeRemovalOriginFromRpcContext({
      caller: resolveRpcCallerIdentity({ pairedDeviceId: 'phone-1', clientKind: 'mobile' }),
      pairedDeviceId: 'phone-1',
      pairedDeviceParentId: 'desk-1',
      callerScope: { kind: 'mobile', delegated: true }
    })
    expect(mobile?.client).toBe('mobile')
    expect(mobile?.deviceId).toMatch(/^[0-9a-f]{16}$/)
    expect(mobile?.parentDeviceId).toBe(pairedDesktop?.deviceId)

    const web = worktreeRemovalOriginFromRpcContext({
      caller: resolveRpcCallerIdentity({ pairedDeviceId: 'web-1' }),
      pairedDeviceId: 'web-1',
      callerScope: { kind: 'runtime-paired', grants: [], browser: true }
    })
    expect(web?.client).toBe('web')
    expect(web?.deviceId).toMatch(/^[0-9a-f]{16}$/)

    const localCli = worktreeRemovalOriginFromRpcContext({
      caller: resolveRpcCallerIdentity({})
    })
    expect(localCli).toEqual({ client: 'local-cli' })

    const pairedCli = worktreeRemovalOriginFromRpcContext({
      caller: resolveRpcCallerIdentity({
        pairedDeviceId: 'desk-1',
        clientCapabilities: [CLI_AGENT_CALLER_CLIENT_CAPABILITY]
      }),
      pairedDeviceId: 'desk-1',
      callerScope: { kind: 'runtime-paired', grants: [] }
    })
    expect(pairedCli?.client).toBe('paired-cli')
    expect(pairedCli?.deviceId).toBe(pairedDesktop?.deviceId)

    // Unverified capability without paired device stays unknown and never reads clientId.
    const unverified = worktreeRemovalOriginFromRpcContext(
      Object.assign(
        {
          caller: resolveRpcCallerIdentity({
            clientKind: 'runtime',
            clientCapabilities: [CLI_AGENT_CALLER_CLIENT_CAPABILITY]
          })
        },
        { clientId: 'Bearer top-secret-bearer-token' }
      )
    )
    expect(unverified).toEqual({ client: 'unknown' })

    const plugin = worktreeRemovalOriginFromRpcContext({
      caller: { kind: 'desktop' },
      plugin: { key: 'acme.cleaner', name: 'Secret Plugin Display Name' }
    })
    expect(plugin?.client).toBe('plugin')
    expect(plugin?.pluginId).toMatch(/^[0-9a-f]{16}$/)
    expect(JSON.stringify(plugin)).not.toContain('Secret Plugin Display Name')
    expect(JSON.stringify(plugin)).not.toContain('acme.cleaner')

    // Skips capture when no trace sink is active.
    setActiveSink(null)
    expect(worktreeRemovalOriginFromWindowSender({ windowKey: 'main' })).toBeUndefined()
    expect(worktreeRemovalOriginFromRpcContext({ caller: { kind: 'local-cli' } })).toBeUndefined()
  })

  it('binds competing queued RPC clients to the winning requester for nested delete and archive', async () => {
    const rmMethod = WORKTREE_METHODS.find((m) => m.name === 'worktree.rm')!
    const archiveMethod = WORKTREE_ARCHIVE_METHODS.find((m) => m.name === 'worktree.archive')!
    const queue = new WorkspaceLifecycleQueue()

    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    const target = {
      id: 'repo::wt-1',
      repoId: 'repo',
      path: '/ws/wt-1',
      hostId: 'local' as const
    }

    const runtime = {
      workspaceLifecycle: queue,
      listRepos: () => [],
      listTerminals: async () => [],
      resolveWorktreeRemovalTarget: async () => target,
      removeManagedWorktreeWithNested: async () =>
        withWorktreeSpan({ stage: 'remove', path: target.path }, async (span) => {
          applyWorktreeRemovalSpanAttributes(span, getWorktreeRemovalOrigin(), 'remove')
          await firstGate
          return { removing: false }
        }),
      archiveManagedWorktree: async () =>
        withWorktreeSpan({ stage: 'remove', path: target.path }, async (span) => {
          applyWorktreeRemovalSpanAttributes(span, getWorktreeRemovalOrigin(), 'archive')
          return { worktreeId: target.id, path: target.path, branch: 'feat' }
        })
    }

    const mobileCtx = {
      runtime,
      caller: { kind: 'paired-device' as const, deviceId: 'phone-winner' },
      pairedDeviceId: 'phone-winner',
      callerScope: { kind: 'mobile' as const },
      clientId: 'Bearer secret-phone-token'
    }
    const webCtx = {
      runtime,
      caller: { kind: 'paired-device' as const, deviceId: 'web-loser' },
      pairedDeviceId: 'web-loser',
      callerScope: { kind: 'runtime-paired' as const, grants: [], browser: true as const },
      clientId: 'Bearer secret-web-token'
    }

    const rmArgs = {
      worktree: 'id:repo::wt-1',
      approvedNestedWorktrees: [{ path: '/ws/wt-1/child', head: 'abc', branch: 'child' }]
    }
    const callHandler = (
      method: { handler: (params: never, context: never) => Promise<unknown> },
      params: unknown,
      context: unknown
    ) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test passes minimal RPC stub params/context to the method handler.
      method.handler(params as never, context as never)

    const first = callHandler(rmMethod, rmArgs, mobileCtx)
    const joined = callHandler(rmMethod, rmArgs, webCtx)
    releaseFirst()
    await Promise.all([first, joined])

    await callHandler(archiveMethod, { worktree: 'id:repo::wt-1' }, webCtx)

    const removeSpans = spans.filter((s) => s.name === 'worktree.remove')
    expect(removeSpans).toHaveLength(2)
    expect(removeSpans[0]?.attributes['removal.client']).toBe('mobile')
    expect(removeSpans[0]?.attributes['removal.action']).toBe('remove')
    expect(removeSpans[1]?.attributes['removal.client']).toBe('web')
    expect(removeSpans[1]?.attributes['removal.action']).toBe('archive')
    expect(JSON.stringify(removeSpans)).not.toContain('secret-phone-token')
    expect(JSON.stringify(removeSpans)).not.toContain('secret-web-token')
  })

  it('matches cleanup-runner removal span to the cleanup runId', async () => {
    const runId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
    const queue = new WorkspaceLifecycleQueue()
    const runtime = {
      workspaceLifecycle: queue,
      getExistingOrchestrationDb: () => null,
      listTerminals: async () => [],
      archiveManagedWorktree: async () =>
        withWorktreeSpan({ stage: 'remove', path: '/ws/clean' }, async (span) => {
          applyWorktreeRemovalSpanAttributes(span, getWorktreeRemovalOrigin(), 'archive')
          return { worktreeId: 'repo::clean', path: '/ws/clean', branch: 'main' }
        })
    }
    const store = {
      getGitHubCache: () => ({ pr: {} })
    }
    const checkedArgs = {
      runtime,
      store,
      workspace: {
        ref: {
          worktreeId: 'repo::clean',
          repoId: 'repo',
          path: '/ws/clean',
          branch: 'main',
          executionHostId: 'local'
        },
        repo: { id: 'repo', path: '/repo', name: 'repo' },
        input: { git: { missingCheckout: false } },
        policy: {}
      },
      recheck: { action: 'archive', reason: 'stale' },
      readAutomationIndex: () => ({ status: 'ok', recurringTargetWorktreeIds: new Set() }),
      now: () => 1_700_000_000_000,
      removalOrigin: { client: 'cleanup-runner', runId }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test provides the subset of cleanup workspace/runtime fields exercised by deleteCheckedWorkspace.
    const outcome = await deleteCheckedWorkspace(checkedArgs as never)
    expect(outcome.outcome).toBe('archived')
    const span = spans.find((s) => s.name === 'worktree.remove')
    expect(span?.attributes['removal.client']).toBe('cleanup-runner')
    expect(span?.attributes['removal.run_id']).toBe(runId)
    expect(span?.attributes['removal.action']).toBe('archive')
  })

  it('persists origin on admission, replays current and legacy records with one outer span, and does not duplicate on retry', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-removal-replay-'))
    createdDirs.push(dir)
    setWorktreeRemovalRecordsDirectory(dir)

    const mobileOrigin = worktreeRemovalOriginFromRpcContext({
      caller: { kind: 'paired-device', deviceId: 'phone-9' },
      pairedDeviceId: 'phone-9',
      callerScope: { kind: 'mobile' }
    })!

    let releaseAdmissionJob!: () => void
    const admissionJobGate = new Promise<void>((resolve) => {
      releaseAdmissionJob = resolve
    })
    let admissionJobStarted!: () => void
    const admissionStarted = new Promise<void>((resolve) => {
      admissionJobStarted = resolve
    })

    // Persist a current record during an attributed removal and verify origin lands on disk.
    const admitted = runWithWorktreeRemovalOrigin(mobileOrigin, () =>
      startBackgroundWorktreeRemoval({
        removal: {
          worktreeId: 'repo::wt-cur',
          repoId: 'repo',
          repoPath: '/repo',
          deleteBranch: false,
          force: true,
          worktree: { path: '/ws/wt-cur', branch: 'b1', head: '1'.repeat(40) }
        },
        run: async () => {
          admissionJobStarted()
          await admissionJobGate
          return {}
        },
        publish: () => {}
      })
    )
    await admissionStarted
    const savedOnDisk = await readWorktreeRemovalRecords(dir)
    expect(savedOnDisk).toHaveLength(1)
    expect(savedOnDisk[0]?.origin).toEqual(mobileOrigin)
    expect(JSON.stringify(savedOnDisk)).not.toContain('phone-9')
    releaseAdmissionJob()
    await admitted
    await drainBackgroundWorktreeRemovals()
    expect(await readWorktreeRemovalRecords(dir)).toHaveLength(0)

    const baseRecord: Omit<WorktreeRemovalRecord, 'worktreeId' | 'worktreePath'> = {
      repoId: 'repo',
      repoPath: '/repo',
      branch: 'b1',
      head: '1'.repeat(40),
      deleteBranch: false,
      force: true,
      requestedAt: 100
    }
    await writeFile(
      worktreeRemovalRecordsFile(dir),
      JSON.stringify({
        version: 1,
        removals: [
          {
            ...baseRecord,
            worktreeId: 'repo::wt-cur',
            worktreePath: '/ws/wt-cur',
            origin: mobileOrigin
          },
          { ...baseRecord, worktreeId: 'repo::wt-legacy', worktreePath: '/ws/wt-legacy' },
          {
            ...baseRecord,
            worktreeId: 'repo::wt-failed',
            worktreePath: '/ws/wt-failed',
            trashPath: '/ws/.orca-trash-11111111-2222-4333-8444-555555555555',
            origin: mobileOrigin,
            failure: { message: 'busy', failedAt: 200 }
          }
        ]
      })
    )
    expect(JSON.stringify(mobileOrigin)).not.toContain('phone-9')

    await loadWorktreeRemovalRecords(dir)
    resumeInterruptedWorktreeRemovals(() => ({
      run: async () => ({}),
      publish: () => {}
    }))
    await drainBackgroundWorktreeRemovals()

    const replaySpans = spans.filter((s) => s.name === 'worktree.remove')
    expect(replaySpans).toHaveLength(2)
    const curSpan = replaySpans.find((s) => s.attributes['worktree.path'] === '/ws/wt-cur')
    const legacySpan = replaySpans.find((s) => s.attributes['worktree.path'] === '/ws/wt-legacy')
    expect(curSpan?.attributes['removal.client']).toBe('replay')
    expect(curSpan?.attributes['removal.original_client']).toBe('mobile')
    expect(curSpan?.attributes['removal.device_id']).toBe(mobileOrigin.deviceId)
    expect(legacySpan?.attributes['removal.client']).toBe('replay')
    expect(legacySpan?.attributes['removal.original_client']).toBe('unknown')

    // Explicit retry must not wrap in a second replay outer span.
    setWorktreeRemovalRecordsDirectory(dir)
    spans.length = 0
    await retryFailedWorktreeRemoval('repo::wt-failed', undefined, () => ({
      run: async () => ({}),
      publish: () => {}
    }))
    await drainBackgroundWorktreeRemovals()
    expect(spans.filter((s) => s.name === 'worktree.remove')).toHaveLength(0)
  })

  it('always records fast git worktree remove even when the worktree-list bucket is saturated', async () => {
    const cwd = '/repo'
    for (let i = 0; i < 65; i += 1) {
      await withGitSpan({ args: ['worktree', 'list', '--porcelain', '-z'], cwd }, async () => 'ok')
    }
    const listSpansBefore = spans.filter((s) => s.attributes['git.variant'] === 'worktree-list-z')
    expect(listSpansBefore).toHaveLength(60)

    await withGitSpan(
      { args: ['worktree', 'remove', '--force', '/ws/wt-1'], cwd },
      async () => 'ok'
    )
    const manual = startGitSpan({ args: ['worktree', 'remove', '/ws/wt-2'], cwd })
    manual.end()

    const removeSpans = spans.filter((s) => s.attributes['git.variant'] === 'worktree-remove')
    expect(removeSpans).toHaveLength(2)
  })
})
