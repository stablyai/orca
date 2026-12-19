import { execFile } from 'node:child_process'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import { deleteFolderWorkspaceRow } from '../../repositories/folder-workspace-deletion'
import type { RuntimeProjectGroupDependencies } from '../../repositories/runtime-project-group-contract'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { tryRemoveRuntimeStaleWorktreeRegistration } from '../catalog/stale-worktree-registration-preflight'
import { getRuntimeWorktreeRemovalOptionsKey } from '../catalog/runtime-worktree-selection'
import { removeRuntimeUnregisteredWorktree } from './runtime-unregistered-worktree-removal'
import { RuntimeWorktreeRemovalInFlight } from './runtime-worktree-removal-in-flight'
import {
  bindCallerStop,
  CALLER_STOP_GRACE_MS,
  replyBeforeCallerStop,
  type BeforeCallerStop,
  type CallerStopAccepted
} from './reply-before-caller-stop'

const execFileAsync = promisify(execFile)
installRealWorkerThreadChildProcesses()
const tempDirs: string[] = []

afterEach(async () => {
  vi.useRealTimers()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

/** A folder workspace whose removal records each step, so tests can read reply/stop order. */
function createFolderRemoval(options: { botHome?: boolean } = {}) {
  const steps: string[] = []
  const rawStore = {
    getFolderWorkspaces: () => [
      { id: 'fw-1', projectGroupId: 'group-1', name: 'Probe', folderPath: '/work/probe' }
    ],
    getProjectGroups: () => [],
    getBots: () => (options.botHome ? [{ id: 'bot-1', folderWorkspaceId: 'fw-1' }] : []),
    getWorkspaceSessionHostIds: () => [],
    removeFolderWorkspace: () => {
      steps.push('forget row')
      return true
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal test double implementing only the RuntimeStore methods read by deleteFolderWorkspaceRow.
  const store = rawStore as unknown as RuntimeStore
  const deps: RuntimeProjectGroupDependencies = {
    getStore: () => store,
    resolveRepo: vi.fn(),
    notifyReposChanged: vi.fn(),
    resolveFolderConnectionId: () => null,
    teardownFolderWorkspacePtys: vi.fn(async () => {
      steps.push('stop terminals')
    }),
    acquireFileWatcherRemoval: vi.fn(async () => {
      steps.push('hold watcher gate')
      return { finish: async () => undefined }
    }),
    cleanupRemovedFolderWorkspaceState: vi.fn(),
    emitWorktreeLifecycle: vi.fn(),
    isBotGroupHome: () => false
  }
  const remove = (beforeCallerStop?: BeforeCallerStop) =>
    deleteFolderWorkspaceRow(deps, 'fw-1', beforeCallerStop ? { beforeCallerStop } : {})
  return { steps, remove }
}

describe('replyBeforeCallerStop', () => {
  it('answers once every refusal passed, then stops the caller after the grace and finishes', async () => {
    vi.useFakeTimers()
    const { steps, remove } = createFolderRemoval()
    const onLateFailure = vi.fn()

    const outcome = await replyBeforeCallerStop(remove, { onLateFailure })
    steps.push('reply')

    expect(outcome).toEqual({ kind: 'accepted', fields: {} })
    // The watcher gate can refuse an overlapping delete, so it is held before the caller hears yes.
    expect(steps).toEqual(['hold watcher gate', 'reply'])
    await vi.advanceTimersByTimeAsync(CALLER_STOP_GRACE_MS)
    expect(steps).toEqual(['hold watcher gate', 'reply', 'stop terminals', 'forget row'])
    expect(onLateFailure).not.toHaveBeenCalled()
  })

  it('reports a refusal to the caller, which nothing has stopped', async () => {
    const { steps, remove } = createFolderRemoval({ botHome: true })

    await expect(replyBeforeCallerStop(remove, { onLateFailure: vi.fn() })).rejects.toThrow(
      'Cannot delete a bot home folder workspace directly'
    )
    expect(steps).toEqual([])
  })

  it('carries what the removal already knows into the early reply', async () => {
    const outcome = await replyBeforeCallerStop(
      async (beforeCallerStop) => {
        await beforeCallerStop({
          archiveHookSkipped: { reason: 'skipped' },
          warning: 'hook skipped'
        })
        await beforeCallerStop()
        return { deleted: true }
      },
      { graceMs: 0, onLateFailure: vi.fn() }
    )

    expect(outcome).toEqual({
      kind: 'accepted',
      fields: { archiveHookSkipped: { reason: 'skipped' }, warning: 'hook skipped' }
    })
  })

  it('logs a failure after the reply instead of leaving it unhandled', async () => {
    const failure = new Error('git worktree remove failed')
    const onLateFailure = vi.fn()

    const outcome = await replyBeforeCallerStop(
      async (beforeCallerStop) => {
        await beforeCallerStop()
        throw failure
      },
      { graceMs: 0, onLateFailure }
    )

    expect(outcome).toEqual({ kind: 'accepted', fields: {} })
    await vi.waitFor(() => expect(onLateFailure).toHaveBeenCalledWith(failure))
  })

  it('stops owned terminals and reports archiveHookSkipped when purging a missing unregistered checkout', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-missing-unregistered-')))
    tempDirs.push(root)
    const missingPath = join(root, 'gone-wt')
    const worktreeId = `repo-1::${missingPath}`
    const repo: Repo = {
      id: 'repo-1',
      path: root,
      displayName: 'repo',
      badgeColor: '',
      addedAt: 0,
      hookSettings: {
        mode: 'override',
        scripts: { setup: '', archive: 'echo archive' },
        commandSourcePolicy: 'local-only'
      }
    }
    const rawStore = {
      getRepo: () => repo,
      getWorktreeMeta: () => undefined,
      setWorktreeMeta: vi.fn()
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double for RuntimeStore methods used by missing-checkout removal.
    const store = rawStore as unknown as RuntimeStore

    for (const requireMissingCheckout of [false, true]) {
      const steps: string[] = []
      const outcome = await replyBeforeCallerStop(
        (beforeCallerStop) =>
          removeRuntimeUnregisteredWorktree({
            repo,
            target: { id: worktreeId, repoId: repo.id, path: missingPath },
            registeredWorktrees: [],
            removedMeta: undefined,
            removedPushTarget: undefined,
            force: true,
            allowUnverifiedPtyStop: false,
            requireMissingCheckout,
            route: { kind: 'local', hostId: LOCAL_EXECUTION_HOST_ID },
            localOptions: {},
            store,
            acquireWatcherRemoval: async () => ({ finish: async () => undefined }),
            stopPtys: async (_id, _allow, accepted?: CallerStopAccepted) => {
              await bindCallerStop(beforeCallerStop, accepted)?.()
              steps.push('stop terminals')
            },
            finishRemoval: () => {
              steps.push('finish removal')
            }
          }),
        { graceMs: 0, onLateFailure: vi.fn() }
      )

      expect(outcome).toEqual({
        kind: 'accepted',
        fields: { archiveHookSkipped: { reason: 'checkout-missing' } }
      })
      await vi.waitFor(() => expect(steps).toEqual(['stop terminals', 'finish removal']))
    }
  })

  it('includes archiveHookSkipped on early replies for requireMissingCheckout stale registrations', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-missing-stale-')))
    tempDirs.push(root)
    const repoPath = join(root, 'repo')
    const wtPath = join(root, 'wt')
    await execFileAsync('git', ['init', '-q', repoPath])
    await execFileAsync('git', ['config', 'user.email', 'test@example.invalid'], { cwd: repoPath })
    await execFileAsync('git', ['config', 'user.name', 'Test'], { cwd: repoPath })
    await writeFile(join(repoPath, 'seed.txt'), 'seed\n')
    await execFileAsync('git', ['add', '-A'], { cwd: repoPath })
    await execFileAsync('git', ['commit', '-qm', 'seed'], { cwd: repoPath })
    await execFileAsync('git', ['worktree', 'add', '-q', '-b', 'stale-branch', wtPath], {
      cwd: repoPath
    })
    const head = (await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: wtPath })).stdout.trim()
    await rm(wtPath, { recursive: true, force: true })

    const worktreeId = `repo-1::${wtPath}`
    const repo: Repo = {
      id: 'repo-1',
      path: repoPath,
      displayName: 'repo',
      badgeColor: '',
      addedAt: 0,
      hookSettings: {
        mode: 'override',
        scripts: { setup: '', archive: 'echo archive' },
        commandSourcePolicy: 'local-only'
      }
    }
    const rawStore = {
      getRepo: () => repo,
      getWorktreeMeta: () => undefined,
      setWorktreeMeta: vi.fn()
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double for RuntimeStore methods used by stale registration preflight.
    const store = rawStore as unknown as RuntimeStore

    const purgeRemovedWorktree = vi.fn(async () => undefined)
    const outcome = await replyBeforeCallerStop(
      (beforeCallerStop) =>
        tryRemoveRuntimeStaleWorktreeRegistration({
          store,
          repo,
          removalTarget: { id: worktreeId, repoId: repo.id, path: wtPath },
          registeredWorktree: {
            path: wtPath,
            head,
            branch: 'refs/heads/stale-branch',
            isBare: false,
            isMainWorktree: false,
            prunable: true
          },
          removedMeta: undefined,
          localWorktreeGitOptions: {},
          removedPushTarget: undefined,
          removalHostId: LOCAL_EXECUTION_HOST_ID,
          deleteBranch: false,
          force: false,
          isArchive: false,
          requireMissingCheckout: true,
          acquireWatcherRemoval: async () => ({ finish: async () => undefined }),
          stopPtys: async (_id, _allow, accepted?: CallerStopAccepted) => {
            await bindCallerStop(beforeCallerStop, accepted)?.()
          },
          rememberPreservedBranch: vi.fn(),
          purgeRemovedWorktree,
          notifyWorktreesChanged: vi.fn()
        }),
      { graceMs: 0, onLateFailure: vi.fn() }
    )

    expect(outcome).toEqual({
      kind: 'accepted',
      fields: { archiveHookSkipped: { reason: 'checkout-missing' } }
    })
    await vi.waitFor(() => expect(purgeRemovedWorktree).toHaveBeenCalledTimes(1))
  })

  it('refuses to coalesce duplicate non-coalescable in-flight removals while keeping ordinary coalescing', () => {
    const inFlight = new RuntimeWorktreeRemovalInFlight()
    const first = Promise.resolve({})
    inFlight.track('scope', null, first)
    expect(() => inFlight.get('scope', 'repo-1::/wt', null)).toThrow(
      'Worktree deletion already in progress: repo-1::/wt'
    )
    inFlight.release('scope', first)

    const ordinary = Promise.resolve({})
    inFlight.track('scope', 'opts', ordinary)
    expect(inFlight.get('scope', 'repo-1::/wt', 'opts')).toBe(ordinary)
  })

  it('does not let a strict PTY-stop caller join an in-flight best-effort removal', () => {
    const inFlight = new RuntimeWorktreeRemovalInFlight()
    const bestEffort = getRuntimeWorktreeRemovalOptionsKey({ allowUnverifiedPtyStop: true })
    const strict = getRuntimeWorktreeRemovalOptionsKey({ allowUnverifiedPtyStop: false })
    inFlight.track('scope', bestEffort, Promise.resolve({}))

    expect(strict).not.toBe(bestEffort)
    expect(() => inFlight.get('scope', 'repo-1::/wt', strict)).toThrow(
      'Worktree deletion already in progress: repo-1::/wt'
    )
  })
})
