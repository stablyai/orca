import { mkdir, mkdtemp, open, readFile, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { runProcess } from '@orca/process-host'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { listWorktreesStrict } from '../../../git/worktrees/catalog/worktree-listing'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'
import { RpcDispatcher } from '../../rpc/dispatcher'
import { WORKTREE_METHODS } from '../../rpc/methods/workspaces/worktree'
import { WORKTREE_ARCHIVE_METHODS } from '../../rpc/methods/workspaces/worktree-archive-methods'
import * as acceptanceQueue from '../../../workspaces/removal/worktree-removal-acceptance-queue'
import { WorkspaceLifecycleQueue } from '../lifecycle/workspace-lifecycle-queue'
import { workspaceLifecycleKey } from '../lifecycle/workspace-lifecycle-commands'
import { loadWorktreeRemovalRecords } from '../../../workspaces/removal/worktree-background-removal'
import {
  closeWorktreeRemovalRecords,
  failedWorktreeRemovals,
  pendingWorktreeRemovals
} from '../../../workspaces/removal/worktree-removal-table'

installRealWorkerThreadChildProcesses()

async function initReplacementFixture() {
  const scratch = await realpath(await mkdtemp(join(tmpdir(), 'orca-scoped-removal-')))
  const repoPath = join(scratch, 'repo')
  const path = join(scratch, 'checkout')
  const git = async (args: string[]) => {
    const result = await runProcess({ program: 'git', args, cwd: repoPath })
    expect(result.code, result.stderr).toBe(0)
  }
  await mkdir(repoPath)
  await git(['init', '-q', '-b', 'main'])
  await git([
    '-c',
    'user.name=Orca',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '--allow-empty',
    '-qm',
    'seed'
  ])
  await git(['worktree', 'add', '-qb', 'feature', path])
  const canonicalPath = (await listWorktreesStrict(repoPath))[1].path
  const repo = { id: 'owner', path: repoPath, displayName: 'repo', badgeColor: '', addedAt: 1 }
  return { scratch, repoPath, path, canonicalPath, repo, git }
}

it('refuses a replacement at the same path, branch and Git admin directory', async () => {
  const { scratch, path, canonicalPath, repo, git } = await initReplacementFixture()
  try {
    const runtime = new OrcaRuntimeService(partialRuntimeStore({ getRepos: () => [repo] }))
    const target = await runtime.resolveWorktreeRemovalTarget(`path:${canonicalPath}`)
    const marker = join(path, '.git')
    // Holding the old inode prevents the filesystem from reusing it for the replacement marker.
    const original = await open(marker)
    try {
      const admin = await original.readFile('utf8')
      expect(target.checkoutGuard?.gitdir).toBeDefined()
      await git(['worktree', 'remove', '--force', path])
      await git(['worktree', 'add', '-q', path, 'feature'])
      expect(await readFile(marker, 'utf8')).toBe(admin)
      await writeFile(join(path, 'keep.txt'), 'replacement')
      await expect(
        runtime.removeManagedWorktree(`id:${target.id}`, { force: true, resolvedTarget: target })
      ).rejects.toThrow('A different checkout is now at')
      expect(await readFile(join(path, 'keep.txt'), 'utf8')).toBe('replacement')
    } finally {
      await original.close()
    }
  } finally {
    await removeTree(scratch)
  }
})

it.each([
  ['worktree.rm (path)', 'worktree.rm', false],
  ['worktree.rm (pinned id)', 'worktree.rm', true],
  ['worktree.archive', 'worktree.archive', false]
] as const)(
  'refuses an out-of-band replacement while unguarded %s waits in the lifecycle queue',
  async (_label, method, pinnedId) => {
    const { scratch, path, canonicalPath, repo, git } = await initReplacementFixture()
    try {
      const store = partialRuntimeStore({
        getRepos: () => [repo],
        getRepo: (id) => (id === repo.id ? repo : undefined)
      })
      const runtime = new OrcaRuntimeService(store)
      const queue = new WorkspaceLifecycleQueue()
      Object.defineProperty(runtime, 'workspaceLifecycle', { value: queue })
      const rpc = new RpcDispatcher({
        runtime,
        methods: [...WORKTREE_METHODS, ...WORKTREE_ARCHIVE_METHODS]
      })
      const worktreeId = `${repo.id}::${canonicalPath}`
      const marker = join(path, '.git')
      const original = await open(marker)
      const blockerStarted = Promise.withResolvers<void>()
      const releaseBlocker = Promise.withResolvers<void>()
      const blocker = queue.submit(workspaceLifecycleKey('local', worktreeId), {
        kind: 'sleep',
        run: async () => {
          blockerStarted.resolve()
          await releaseBlocker.promise
        }
      })
      const resolved = Promise.withResolvers<void>()
      const resolveOriginal = runtime.resolveWorktreeRemovalTarget.bind(runtime)
      vi.spyOn(runtime, 'resolveWorktreeRemovalTarget').mockImplementationOnce(async (...args) => {
        const target = await resolveOriginal(...args)
        resolved.resolve()
        return target
      })
      try {
        await blockerStarted.promise
        const pending = rpc.dispatch({
          id: method,
          authToken: 'test',
          method,
          params:
            method === 'worktree.rm'
              ? {
                  worktree: pinnedId ? `id:${worktreeId}` : `path:${canonicalPath}`,
                  ...(pinnedId ? { hostId: 'local' } : {}),
                  force: true,
                  waitForBackgroundRemoval: true
                }
              : { worktree: `path:${canonicalPath}` }
        })
        await resolved.promise
        await new Promise<void>((resolve) => setImmediate(resolve))
        await git(['worktree', 'remove', '--force', path])
        await git(['worktree', 'add', '-q', path, 'feature'])
        await writeFile(join(path, 'keep.txt'), 'replacement')
        releaseBlocker.resolve()
        await blocker
        const reply = await pending
        expect(reply).toMatchObject({
          ok: false,
          error: { message: expect.stringContaining('A different checkout is now at') }
        })
        expect(await readFile(join(path, 'keep.txt'), 'utf8')).toBe('replacement')
      } finally {
        releaseBlocker.resolve()
        await blocker
        await original.close()
      }
    } finally {
      await removeTree(scratch)
    }
  }
)

it('refuses a nested child replaced with the same branch and HEAD after approval', async () => {
  const { scratch, repoPath, path, canonicalPath, repo, git } = await initReplacementFixture()
  try {
    const childPath = join(path, 'nested')
    await git(['worktree', 'add', '-qb', 'nested-feature', childPath])
    const listed = await listWorktreesStrict(repoPath)
    const parentInfo = listed.find((item) => item.path === canonicalPath)!
    const childInfo = listed.find((item) => item.path.endsWith('nested'))!
    const runtime = new OrcaRuntimeService(partialRuntimeStore({ getRepos: () => [repo] }))
    const childMarker = join(childInfo.path, '.git')
    const originalChild = await open(childMarker)
    const lockEntered = Promise.withResolvers<void>()
    const releaseLock = Promise.withResolvers<void>()
    const holdAcceptance = acceptanceQueue.runSerializedWorktreeRemovalAcceptance(
      repo.path,
      async () => {
        lockEntered.resolve()
        await releaseLock.promise
      }
    )
    try {
      await lockEntered.promise
      const childQueuedForAcceptance = Promise.withResolvers<void>()
      const originalRunSerialized = acceptanceQueue.runSerializedWorktreeRemovalAcceptance
      vi.spyOn(acceptanceQueue, 'runSerializedWorktreeRemovalAcceptance').mockImplementationOnce(
        (repoPathArg, fn) => {
          childQueuedForAcceptance.resolve()
          return originalRunSerialized(repoPathArg, fn)
        }
      )
      const childRemoved = runtime.removeManagedWorktreeWithNested(
        `id:${repo.id}::${canonicalPath}`,
        [
          { path: parentInfo.path, head: parentInfo.head, branch: parentInfo.branch },
          { path: childInfo.path, head: childInfo.head, branch: childInfo.branch }
        ],
        { force: true, hostId: 'local' }
      )
      // Wait for approval, child guard capture, and route listing to reach serialized acceptance before swapping the child.
      await childQueuedForAcceptance.promise
      await git(['worktree', 'remove', '--force', childInfo.path])
      await git(['worktree', 'add', '-q', childInfo.path, 'nested-feature'])
      await writeFile(join(childInfo.path, 'keep-child.txt'), 'replacement-child')
      releaseLock.resolve()
      await holdAcceptance
      await expect(childRemoved).rejects.toThrow('A different checkout is now at')
      expect(await readFile(join(childInfo.path, 'keep-child.txt'), 'utf8')).toBe(
        'replacement-child'
      )
    } finally {
      releaseLock.resolve()
      await holdAcceptance
      await originalChild.close()
    }
  } finally {
    await removeTree(scratch)
  }
})

it('refuses deletion when the project registration changes after target resolution', async () => {
  const { scratch, path, canonicalPath, repo } = await initReplacementFixture()
  try {
    let registeredRepo = { ...repo }
    const store = partialRuntimeStore({
      getRepos: () => [registeredRepo],
      getRepoForHost: (id, hostId) =>
        id === registeredRepo.id && hostId === 'local' ? registeredRepo : undefined
    })
    const runtime = new OrcaRuntimeService(store)
    const target = await runtime.resolveWorktreeRemovalTarget(`path:${canonicalPath}`)
    registeredRepo = { ...repo, path: join(scratch, 'other-repo') }
    await expect(
      runtime.removeManagedWorktree(`id:${target.id}`, { force: true, resolvedTarget: target })
    ).rejects.toThrow('Project registration changed during worktree deletion')
    expect(await readFile(join(path, '.git'), 'utf8')).toContain('gitdir:')
  } finally {
    await removeTree(scratch)
  }
})

it('reports branchDeleted and branchDeleteOutcome through worktree.rm RPC', async () => {
  const { scratch, repoPath, canonicalPath, repo, git } = await initReplacementFixture()
  const recordsDir = join(scratch, 'records')
  await mkdir(recordsDir, { recursive: true })
  await loadWorktreeRemovalRecords(recordsDir)
  try {
    const store = partialRuntimeStore({
      getRepos: () => [repo],
      getRepo: (id) => (id === repo.id ? repo : undefined),
      removeWorktreeMeta: () => {}
    })
    const runtime = new OrcaRuntimeService(store)
    vi.spyOn(runtime, 'stopPtysForDestructiveWorktreeRemoval').mockResolvedValue(undefined)
    const rpc = new RpcDispatcher({ runtime, methods: [...WORKTREE_METHODS] })

    // deleteBranch: false -> skipped
    const skippedReply = await rpc.dispatch({
      id: 'rm-skip',
      authToken: 'test',
      method: 'worktree.rm',
      params: {
        worktree: `path:${canonicalPath}`,
        deleteBranch: false,
        allowUnverifiedPtyStop: true,
        waitForBackgroundRemoval: true
      }
    })
    expect(skippedReply.ok, JSON.stringify(skippedReply)).toBe(true)
    expect(skippedReply).toMatchObject({
      ok: true,
      result: { removed: true, branchDeleted: false, branchDeleteOutcome: 'skipped' }
    })

    // deleteBranch: true on merged branch -> deleted
    const mergedPath = join(scratch, 'merged-checkout')
    await git(['worktree', 'add', '-q', mergedPath, 'feature'])
    const deletedReply = await rpc.dispatch({
      id: 'rm-delete',
      authToken: 'test',
      method: 'worktree.rm',
      params: {
        worktree: `path:${mergedPath}`,
        deleteBranch: true,
        allowUnverifiedPtyStop: true,
        waitForBackgroundRemoval: true
      }
    })
    expect(deletedReply).toMatchObject({
      ok: true,
      result: { removed: true, branchDeleted: true, branchDeleteOutcome: 'deleted' }
    })

    // deleteBranch: true on pushed-to-upstream-only branch -> preserved
    const originPath = join(scratch, 'origin.git')
    await git(['init', '-q', '--bare', originPath])
    await git(['remote', 'add', 'origin', originPath])
    await git(['push', '-q', '-u', 'origin', 'main'])
    await git(['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main'])
    const unmergedPath = join(scratch, 'unmerged-checkout')
    await git(['worktree', 'add', '-qb', 'unmerged', unmergedPath])
    await writeFile(join(unmergedPath, 'work.txt'), 'unmerged\n')
    const gitInUnmerged = async (args: string[]) => {
      const res = await runProcess({ program: 'git', args, cwd: unmergedPath })
      expect(res.code, res.stderr).toBe(0)
      return res.stdout.trim()
    }
    await gitInUnmerged(['add', 'work.txt'])
    await gitInUnmerged([
      '-c',
      'user.name=Orca',
      '-c',
      'user.email=test@example.invalid',
      'commit',
      '-qm',
      'wip'
    ])
    await gitInUnmerged(['push', '-q', '-u', 'origin', 'unmerged'])
    const head = await gitInUnmerged(['rev-parse', 'HEAD'])

    const preservedReply = await rpc.dispatch({
      id: 'rm-preserve',
      authToken: 'test',
      method: 'worktree.rm',
      params: {
        worktree: `path:${unmergedPath}`,
        deleteBranch: true,
        allowUnverifiedPtyStop: true,
        waitForBackgroundRemoval: true
      }
    })
    expect(preservedReply).toMatchObject({
      ok: true,
      result: {
        removed: true,
        branchDeleted: false,
        branchDeleteOutcome: 'preserved',
        preservedBranch: { branchName: 'unmerged', head }
      }
    })
    const remainingHead = await runProcess({
      program: 'git',
      args: ['rev-parse', 'refs/heads/unmerged'],
      cwd: repoPath
    })
    expect(remainingHead.stdout.trim()).toBe(head)
  } finally {
    pendingWorktreeRemovals.clear()
    failedWorktreeRemovals.clear()
    await closeWorktreeRemovalRecords()
    await removeTree(scratch)
  }
})
