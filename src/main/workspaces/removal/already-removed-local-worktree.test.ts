// Real Git: an archive hook that removes or moves the worktree itself (#54833).
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { removeTree } from '../../../shared/file-write/windows-transient-lock-removal'
import type { RemoveWorktreeResult } from '../../../shared/worktree/create-types'
import type { GitWorktreeInfo } from '../../../shared/worktree/types'
import type * as Hooks from '../../workspace-hooks/hooks'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { WorktreeIpcContext } from '../../ipc/worktrees/worktree-ipc-context'
import { listWorktreesStrict } from '../../git/worktrees/catalog/worktree-listing'
import { areWorktreePathsEqual } from '../../git/worktrees/catalog/worktree-path-comparison'
import { removeRuntimeRegisteredLocalWorktree } from '../../runtime/workspaces/removal/runtime-registered-local-worktree-removal'
import { removeRegisteredLocalWorktree } from '../../ipc/worktrees/removal/remove-registered-local-worktree'

const execFileAsync = promisify(execFile)
installRealWorkerThreadChildProcesses()

let archiveHook: () => Promise<void> = async () => {}
let calls: string[] = []
vi.mock('../../workspace-hooks/hooks', async (importOriginal) => ({
  ...(await importOriginal<typeof Hooks>()),
  getEffectiveHooksAsync: async () => ({ scripts: { archive: 'teardown' } }),
  runHook: async () => {
    await archiveHook()
    return { success: true, output: '', exitCode: 0 }
  }
}))
vi.mock('../../ipc/worktrees/removal/worktree-removal-ownership', () => ({
  stopPtysForDestructiveWorktreeRemoval: async () => void calls.push('stopPtys'),
  // The desktop path checks for outside processes, then stops PTYs, in this one step.
  stopProcessesForLocalRemoval: async () => void calls.push('stopPtys'),
  removeDeletedCheckoutMetadataAndTransientState: async () => void calls.push('purge')
}))

let scratchDir = ''
let repoPath = ''
let worktreePath = ''

async function git(args: string[], cwd: string): Promise<string> {
  return (await execFileAsync('git', args, { cwd })).stdout
}

beforeEach(async () => {
  calls = []
  scratchDir = await realpath(await mkdtemp(join(tmpdir(), 'orca-already-removed-')))
  repoPath = join(scratchDir, 'repo')
  worktreePath = join(scratchDir, 'feature')
  await mkdir(repoPath)
  await git(['init', '-q', '-b', 'main'], repoPath)
  await git(['config', 'user.email', 'removal@example.invalid'], repoPath)
  await git(['config', 'user.name', 'Worktree Removal'], repoPath)
  await git(['config', 'maintenance.auto', 'false'], repoPath)
  await writeFile(join(repoPath, 'seed.txt'), 'seed\n')
  await git(['add', '-A'], repoPath)
  await git(['commit', '-qm', 'seed'], repoPath)
  await git(['worktree', 'add', '-q', worktreePath, '-b', 'feature'], repoPath)
})

afterEach(async () => {
  archiveHook = async () => {}
  await removeTree(scratchDir)
})

async function registeredRow(path: string): Promise<GitWorktreeInfo | undefined> {
  return (await listWorktreesStrict(repoPath)).find((worktree) =>
    areWorktreePathsEqual(worktree.path, path)
  )
}

async function branchHead(name: string): Promise<string> {
  return (
    await git(['for-each-ref', '--format=%(objectname)', `refs/heads/${name}`], repoPath)
  ).trim()
}

const repo = () => ({ id: 'repo', path: repoPath, displayName: 'repo', badgeColor: '', addedAt: 0 })
const gate = async () => ({
  finish: async (removed: boolean) => void calls.push(`gate:${removed}`)
})

function deleteThroughRuntime(
  registeredWorktree: GitWorktreeInfo,
  overrides: Partial<Parameters<typeof removeRuntimeRegisteredLocalWorktree>[0]> = {}
): Promise<RemoveWorktreeResult> {
  return removeRuntimeRegisteredLocalWorktree({
    repo: repo(),
    target: { id: `repo::${worktreePath}`, repoId: 'repo', path: worktreePath },
    registeredWorktree,
    removedPushTarget: undefined,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: no push target, so cleanup never reads the store.
    store: {} as RuntimeStore,
    localOptions: {},
    hasLocalOptions: false,
    force: false,
    runHooks: true,
    allowFailedArchiveHook: false,
    allowUnverifiedPtyStop: false,
    deleteBranch: true,
    isArchive: false,
    acquireWatcherRemoval: gate,
    stopPtys: async () => void calls.push('stopPtys'),
    closeWatchers: async () => {},
    preserveBranchHead: (value) => value ?? {},
    finishRemoval: async () => void calls.push('purge'),
    onRemoved: () => {},
    publish: () => {},
    ...overrides
  })
}

// The desktop executor runs the archive hook, then hands the pre-hook row to this step.
async function deleteThroughDesktop(
  registeredWorktree: GitWorktreeInfo
): Promise<RemoveWorktreeResult> {
  await archiveHook()
  const context = {
    store: null,
    runtime: {
      acquireFileWatcherRemoval: gate,
      clearOptimisticReconcileToken: () => {},
      publishWorktreeRemovalChange: () => {}
    }
  }
  return removeRegisteredLocalWorktree(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the already-removed path reads only these members.
    context as unknown as WorktreeIpcContext,
    { worktreeId: `repo::${worktreePath}` },
    repo(),
    'repo',
    registeredWorktree,
    'local',
    undefined,
    {},
    false,
    true
  )
}

const removeWorktreeInHook = () =>
  git(['worktree', 'remove', '--force', worktreePath], repoPath).then(() => undefined)

describe.each([
  ['runtime', deleteThroughRuntime],
  ['desktop', deleteThroughDesktop]
])('%s delete after the archive hook', (_name, deleteWorkspace) => {
  it('finishes the delete when the hook already removed the worktree', async () => {
    archiveHook = removeWorktreeInHook

    await expect(deleteWorkspace((await registeredRow(worktreePath))!)).resolves.toEqual({
      branchDeleted: true,
      branchDeleteOutcome: 'deleted'
    })
    expect(calls).toEqual(['stopPtys', 'gate:true', 'purge'])
    // Same merge-proof policy as a normal delete: the merged branch goes.
    expect(await branchHead('feature')).toBe('')
  })

  it('preserves an unmerged branch when the hook already removed the worktree', async () => {
    await writeFile(join(worktreePath, 'work.txt'), 'work\n')
    await git(['add', '-A'], worktreePath)
    await git(['commit', '-qm', 'work'], worktreePath)
    const head = await branchHead('feature')
    archiveHook = removeWorktreeInHook

    await expect(deleteWorkspace((await registeredRow(worktreePath))!)).resolves.toEqual({
      branchDeleted: false,
      branchDeleteOutcome: 'preserved',
      preservedBranch: { branchName: 'feature', head }
    })
    expect(await branchHead('feature')).toBe(head)
  })

  it('still refuses when the hook moved the worktree', async () => {
    const movedPath = join(scratchDir, 'moved')
    archiveHook = () =>
      git(['worktree', 'move', worktreePath, movedPath], repoPath).then(() => undefined)

    const registered = (await registeredRow(worktreePath))!
    await expect(deleteWorkspace(registered)).rejects.toThrow(
      'Worktree registration changed during deletion'
    )
    expect(calls).toEqual([])
    expect((await registeredRow(movedPath))?.branch).toBe('refs/heads/feature')
    expect(await branchHead('feature')).toBe(registered.head)
  })

  it('finishes the delete when the hook removed a detached worktree', async () => {
    await git(['checkout', '-q', '--detach'], worktreePath)
    archiveHook = removeWorktreeInHook

    await expect(deleteWorkspace((await registeredRow(worktreePath))!)).resolves.toEqual({
      branchDeleted: false,
      branchDeleteOutcome: 'detached'
    })
    expect(calls).toEqual(['stopPtys', 'gate:true', 'purge'])
  })

  it('still refuses when the hook moved a detached worktree', async () => {
    await git(['checkout', '-q', '--detach'], worktreePath)
    const movedPath = join(scratchDir, 'moved')
    archiveHook = () =>
      git(['worktree', 'move', worktreePath, movedPath], repoPath).then(() => undefined)

    const registered = (await registeredRow(worktreePath))!
    await expect(deleteWorkspace(registered)).rejects.toThrow(
      'Worktree registration changed during deletion'
    )
    expect(calls).toEqual([])
    expect((await registeredRow(movedPath))?.head).toBe(registered.head)
  })
})

describe('runtime archive after the hook removed the worktree', () => {
  const archive = { deleteBranch: false, isArchive: true }
  const markArchived = async () => void calls.push('markArchived')

  it('archives when the hook kept the branch', async () => {
    archiveHook = removeWorktreeInHook
    const registered = (await registeredRow(worktreePath))!

    await expect(
      deleteThroughRuntime(registered, { ...archive, beforeCheckoutDelete: markArchived })
    ).resolves.toEqual({
      branchDeleted: false,
      branchDeleteOutcome: 'skipped'
    })
    expect(calls).toEqual(['stopPtys', 'markArchived', 'gate:true', 'purge'])
    expect(await branchHead('feature')).toBe(registered.head)
  })

  it('refuses before marking when the hook also deleted the branch', async () => {
    archiveHook = async () => {
      await removeWorktreeInHook()
      await git(['branch', '-D', 'feature'], repoPath)
    }

    await expect(
      deleteThroughRuntime((await registeredRow(worktreePath))!, {
        ...archive,
        beforeCheckoutDelete: markArchived
      })
    ).rejects.toThrow('Branch "feature" no longer exists, so this workspace cannot be archived.')
    expect(calls).toEqual([])
  })
})
