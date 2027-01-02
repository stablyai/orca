import { worktreeRemovalLifetime } from '../../../workspaces/removal/worktree-removal-lifetime'
import * as hookRunner from '../../../workspace-hooks/hooks'
import { createHash } from 'node:crypto'
import { getDefaultRepoHookSettings } from '#shared/workspace-setup/repo-hook-settings-defaults'
import {
  withOrcaHookRepoAlwaysTrusted,
  withOrcaHookScriptConfirmed
} from '#shared/workspace-setup/hooks/orca-hook-trust-entries'
import {
  chmod,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  readlink,
  realpath,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { runProcess } from '@orca/process-host'
import type { Repo } from '#shared/repository/repo-types'
import { removeTree } from '#shared/file-write/windows-transient-lock-removal'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { listWorktreesStrict } from '../../../git/worktrees/catalog/worktree-listing'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'
import { mergeWorktreeMetaForWrite } from '../../../persistence/loading-store/worktree-metadata/worktree-meta-write-normalization'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import {
  readWorkspaceCleanupRemovalEvidence,
  type WorkspaceCleanupRemovalEvidence
} from '../../../workspaces/cleanup/workspace-cleanup-terminal-activity'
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

it('refuses to remove a checkout or project named by a symlink path', async () => {
  const { scratch, repoPath, path, repo } = await initReplacementFixture()
  try {
    const checkoutLink = join(scratch, 'checkout-link')
    const projectLink = join(scratch, 'project-link')
    await symlink(path, checkoutLink)
    await symlink(repoPath, projectLink)
    const runtime = new OrcaRuntimeService(
      partialRuntimeStore({ getProjects: () => [], getRepos: () => [repo] })
    )
    for (const selector of [`path:${checkoutLink}`, checkoutLink]) {
      await expect(
        runtime.parts.workspaces.removeManagedWorktree(selector, { force: true })
      ).rejects.toThrow('selector_not_found')
    }
    await expect(runtime.removeProject(`path:${projectLink}`)).rejects.toThrow('repo_not_found')
    await expect(readFile(join(path, '.git'), 'utf8')).resolves.toContain('gitdir:')
  } finally {
    await removeTree(scratch)
  }
})

it('refuses a replacement at the same path, branch and Git admin directory', async () => {
  const { scratch, path, canonicalPath, repo, git } = await initReplacementFixture()
  try {
    const runtime = new OrcaRuntimeService(
      partialRuntimeStore({ getProjects: () => [], getRepos: () => [repo] })
    )
    const target = await runtime.parts.workspaces.resolveWorktreeRemovalTarget(
      `path:${canonicalPath}`
    )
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
        runtime.parts.workspaces.removeManagedWorktree(`id:${target.id}`, {
          force: true,
          resolvedTarget: target
        })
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
        getProjects: () => [],
        getRepos: () => [repo],
        getRepo: (id) => (id === repo.id ? repo : undefined)
      })
      const runtime = new OrcaRuntimeService(store)
      const queue = new WorkspaceLifecycleQueue()
      Object.defineProperty(runtime.parts.workspaces, 'workspaceLifecycle', { value: queue })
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
      const resolveOriginal = runtime.parts.workspaces.resolveWorktreeRemovalTarget.bind(
        runtime.parts.workspaces
      )
      vi.spyOn(runtime.parts.workspaces, 'resolveWorktreeRemovalTarget').mockImplementationOnce(
        async (...args) => {
          const target = await resolveOriginal(...args)
          resolved.resolve()
          return target
        }
      )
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

it('keeps the workspace of another project that lies inside, on delete, delete all and archive', async () => {
  const { scratch, repoPath, path, canonicalPath, repo, git } = await initReplacementFixture()
  try {
    const other = { ...repo, id: 'other', path: join(scratch, 'other'), displayName: 'other' }
    await git(['clone', '-q', repoPath, other.path])
    await git(['-C', other.path, 'worktree', 'add', '-qb', 'inner', join(path, 'inner')])
    const [, inner] = await listWorktreesStrict(other.path)
    const work = join(inner.path, 'work.txt')
    await writeFile(work, 'unsaved')
    const meta = mergeWorktreeMetaForWrite(undefined, {})
    const store = partialRuntimeStore({
      getProjects: () => [],
      getProjectHostSetups: () => [],
      getRepos: () => [repo, other],
      getAllWorktreeMeta: () => ({ [`${other.id}::${inner.path}`]: meta })
    })
    const rpc = new RpcDispatcher({
      runtime: new OrcaRuntimeService(store),
      methods: [...WORKTREE_METHODS, ...WORKTREE_ARCHIVE_METHODS]
    })
    const worktree = `id:${repo.id}::${canonicalPath}`
    for (const [method, params] of [
      ['worktree.rm', { worktree, force: true, waitForBackgroundRemoval: true }],
      ['worktree.previewNestedRemoval', { worktree }],
      ['worktree.archive', { worktree }]
    ] as const) {
      expect(await rpc.dispatch({ id: method, authToken: 'test', method, params })).toMatchObject({
        ok: false,
        error: {
          message: `Refusing to delete worktree because it contains another registered worktree: ${inner.path}`
        }
      })
      expect(await readFile(work, 'utf8')).toBe('unsaved')
    }
  } finally {
    await removeTree(scratch)
  }
})

it('deletes no nested worktree while one of them is also a folder project', async () => {
  const { scratch, repoPath, path, canonicalPath, repo, git } = await initReplacementFixture()
  try {
    await git(['worktree', 'add', '-qb', 'nested-feature', join(path, 'nested')])
    const approved = (await listWorktreesStrict(repoPath)).slice(1)
    const nested = approved.find((item) => item.path !== canonicalPath)!.path
    const folder: Repo = {
      ...repo,
      id: 'saved',
      path: nested,
      displayName: 'saved',
      kind: 'folder'
    }
    const runtime = new OrcaRuntimeService(
      partialRuntimeStore({ getProjects: () => [], getRepos: () => [repo, folder] })
    )
    await expect(
      runtime.parts.workspaceRemoval.nestedWorktreeRemoval.remove(
        `id:${repo.id}::${canonicalPath}`,
        approved.map(({ path, head, branch }) => ({ path, head, branch })),
        { force: true, hostId: 'local' }
      )
    ).rejects.toThrow(
      `Refusing to delete worktree because it contains another registered worktree: ${nested}`
    )
    expect(await readdir(nested)).toEqual(['.git'])
  } finally {
    await removeTree(scratch)
  }
})

function phoneRemoval(repo: Repo, canonicalPath: string, current?: string) {
  const withScript: Repo = {
    ...repo,
    hookSettings: {
      mode: 'auto',
      scripts: { setup: '', archive: 'echo ran>> archive.log\nexit 1' }
    }
  }
  const worktreeId = `${repo.id}::${canonicalPath}`
  const meta = { ...mergeWorktreeMetaForWrite(undefined, {}), instanceId: current }
  const store = partialRuntimeStore({
    getProjects: () => [],
    getProjectHostSetups: () => [],
    parts: { projects: { getProjectOwner: () => undefined } },
    getRepos: () => [withScript],
    getRepo: (id) => (id === repo.id ? withScript : undefined),
    getWorktreeMeta: (id) => (id === worktreeId ? meta : undefined),
    getAllWorktreeMeta: () => ({ [worktreeId]: meta })
  })
  const runtime = new OrcaRuntimeService(store)
  const rpc = new RpcDispatcher({ runtime, methods: WORKTREE_METHODS })
  return (options: Record<string, unknown>) =>
    rpc.dispatch({
      id: 'rm',
      authToken: 'test',
      method: 'worktree.rm',
      params: {
        worktree: `id:${worktreeId}`,
        force: true,
        runHooks: true,
        waitForBackgroundRemoval: true,
        ...options
      }
    })
}

it("keeps a file that a phone's delete sheet did not show, before and after the archive script fails", async () => {
  const { scratch, path, canonicalPath, repo } = await initReplacementFixture()
  try {
    const remove = phoneRemoval(repo, canonicalPath)
    const phoneDelete = (waiver: { allowFailedArchiveHook?: true } = {}) =>
      remove({ keepUncommittedChanges: true, ...waiver })
    const unseen = join(path, 'unseen.txt')
    const refusedOver = (rows: string) => ({
      ok: false,
      error: { message: expect.stringMatching(new RegExp(`changes\\.\\n.*\\n${rows}$`)) }
    })
    await writeFile(unseen, 'work')
    expect(await phoneDelete()).toMatchObject(refusedOver('\\?\\? unseen\\.txt'))
    expect((await readdir(path)).sort()).toEqual(['.git', 'unseen.txt'])

    await rm(unseen)
    expect(await phoneDelete()).toMatchObject({
      ok: false,
      error: { code: 'worktree_archive_hook_failed' }
    })
    await writeFile(unseen, 'work')
    const deleteAnyway = () => phoneDelete({ allowFailedArchiveHook: true })
    expect(await deleteAnyway()).toMatchObject(refusedOver('\\?\\? unseen\\.txt'))
    expect(await readFile(join(path, 'archive.log'), 'utf8')).toMatch(/^ran\s*$/)

    await rm(unseen)
    expect(await phoneDelete()).toMatchObject(refusedOver('\\?\\? archive\\.log'))
    // This runtime has no terminal controller, so a delete past the check stops there, after the script.
    await deleteAnyway()
    expect(await readFile(join(path, 'archive.log'), 'utf8')).toMatch(/^ran\s+ran\s*$/)
  } finally {
    await removeTree(scratch)
  }
})

// Data loss: a path can hold another workspace by the time a phone's delete arrives.
it.each([
  ['leaves another workspace alone', 'seen', 'replacement', false],
  ['leaves a workspace without an id alone', 'seen', undefined, false],
  ['goes on with the same workspace', 'seen', 'seen', true],
  ['goes on when the caller names none', undefined, 'replacement', true]
] as const)('worktree.rm %s', async (_case, requested, current, accepted) => {
  const { scratch, path, canonicalPath, repo } = await initReplacementFixture()
  try {
    const remove = phoneRemoval(repo, canonicalPath, current)
    const reply = await remove(requested ? { worktreeInstanceId: requested } : {})
    // The script fails on purpose, so an accepted delete stops right after running it.
    expect(reply).toMatchObject({
      ok: false,
      error: accepted
        ? { code: 'worktree_archive_hook_failed' }
        : { message: expect.stringContaining('A different checkout is now at') }
    })
    expect((await readdir(path)).sort()).toEqual(accepted ? ['.git', 'archive.log'] : ['.git'])
  } finally {
    await removeTree(scratch)
  }
})

it('refuses a nested child replaced with the same branch and HEAD after approval', async () => {
  const { scratch, repoPath, path, canonicalPath, repo, git } = await initReplacementFixture()
  try {
    const childPath = join(path, 'nested')
    await git(['worktree', 'add', '-qb', 'nested-feature', childPath])
    const listed = await listWorktreesStrict(repoPath)
    const parentInfo = listed.find((item) => item.path === canonicalPath)!
    const childInfo = listed.find((item) => item.path.endsWith('nested'))!
    const runtime = new OrcaRuntimeService(
      partialRuntimeStore({ getProjects: () => [], getRepos: () => [repo] })
    )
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
      const childRemoved = runtime.parts.workspaceRemoval.nestedWorktreeRemoval.remove(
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

it('refuses a worktree.rm whose approved archive script is no longer in orca.yaml', async () => {
  const { scratch, repoPath, path, canonicalPath, repo } = await initReplacementFixture()
  try {
    await writeFile(join(repoPath, 'orca.yaml'), 'scripts:\n  archive: echo changed\n')
    const store = partialRuntimeStore({
      getProjects: () => [],
      getRepos: () => [repo],
      getRepo: (id) => (id === repo.id ? repo : undefined)
    })
    const rpc = new RpcDispatcher({
      runtime: new OrcaRuntimeService(store),
      methods: WORKTREE_METHODS
    })
    const reply = await rpc.dispatch({
      id: 'rm',
      authToken: 'test',
      method: 'worktree.rm',
      params: {
        worktree: `path:${canonicalPath}`,
        force: true,
        runHooks: true,
        // sha256 of "echo approved"
        approvedArchiveHash: '3cd400b72ce0ef0b7e5756c88d48b6add3e9c2bdc48ee9bed4cd07ba5417101a',
        waitForBackgroundRemoval: true
      }
    })
    expect(reply).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('orca.yaml changed after you approved it') }
    })
    expect(await readFile(join(path, '.git'), 'utf8')).toContain('gitdir:')
  } finally {
    await removeTree(scratch)
  }
})

it('asks beforePtyStop last, right before the first PTY stop, and keeps the checkout when it refuses', async () => {
  const { scratch, path, canonicalPath, repo, repoPath } = await initReplacementFixture()
  const recordsDir = join(scratch, 'records')
  await mkdir(recordsDir, { recursive: true })
  await loadWorktreeRemovalRecords(recordsDir)
  try {
    const store = partialRuntimeStore({
      getProjectGroups: () => [],
      getProjects: () => [],
      getRepos: () => [repo],
      getRepo: (id) => (id === repo.id ? repo : undefined),
      removeWorktreeMeta: () => {},
      setWorktreeMeta: (_target, meta) => mergeWorktreeMetaForWrite(undefined, meta)
    })
    const runtime = new OrcaRuntimeService(store)
    // No PTY controller here to prove terminal liveness; this worktree has no terminals.
    vi.spyOn(runtime.parts.queries, 'listTerminals').mockResolvedValue({
      terminals: [],
      totalCount: 0,
      truncated: false
    })
    const order: string[] = []
    let holding = false
    let sessions = [{ id: `${repo.id}::${canonicalPath}@@pty`, cwd: canonicalPath, title: 'zsh' }]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worktree teardown only lists the provider's processes and shuts them down.
    const provider = {
      listProcesses: async () => {
        // The hold inspects through the same listing, so label it apart from the teardown's.
        order.push(holding ? 'hold-list' : 'teardown-list')
        return sessions
      },
      shutdown: async () => {
        order.push('stop')
      }
    } as unknown as IPtyProvider
    vi.spyOn(runtime.parts.host, 'getLocalProvider').mockReturnValue(provider)
    const resumed = new Error('terminal resumed')
    await expect(
      runtime.parts.workspaces.removeManagedWorktree(`path:${canonicalPath}`, {
        waitForBackgroundRemoval: true,
        beforePtyStop: async () => {
          order.push('refuse')
          throw resumed
        }
      })
    ).rejects.toBe(resumed)
    expect(order).toEqual(['teardown-list', 'refuse'])
    expect(await readFile(join(path, '.git'), 'utf8')).toContain('gitdir:')
    const branch = await runProcess({
      program: 'git',
      args: ['rev-parse', '--verify', 'refs/heads/feature'],
      cwd: repoPath
    })
    expect(branch.code).toBe(0)

    sessions = []
    // A tab moved away during the stops still works in this checkout.
    const movedAway = new Error('tab moved away')
    await expect(
      runtime.parts.workspaces.removeManagedWorktree(`path:${canonicalPath}`, {
        waitForBackgroundRemoval: true,
        beforePtyStop: async () => {},
        afterPtyStop: async () => {
          order.push('refuse-late')
          throw movedAway
        }
      })
    ).rejects.toBe(movedAway)
    expect(order.splice(2)).toEqual(['teardown-list', 'refuse-late'])
    expect(await readFile(join(path, '.git'), 'utf8')).toContain('gitdir:')
    // Cleanup's real veto: the pending removal must not hide the worktree's row, or no workspace is ever idle.
    let evidence: WorkspaceCleanupRemovalEvidence | null | undefined
    await runtime.parts.workspaces.removeManagedWorktree(`path:${canonicalPath}`, {
      waitForBackgroundRemoval: true,
      beforePtyStop: async () => {
        holding = true
        evidence = await readWorkspaceCleanupRemovalEvidence(
          runtime,
          runtime.parts.overview,
          `${repo.id}::${canonicalPath}`
        )
        holding = false
      }
    })
    expect(evidence).toMatchObject({
      summary: { isActive: false, unverifiableTerminalCount: 0, agents: [] },
      terminalBlocker: null
    })
    expect(order).toEqual(['teardown-list', 'refuse', 'teardown-list', 'hold-list'])
    expect((await listWorktreesStrict(repoPath)).map((worktree) => worktree.path)).not.toContain(
      canonicalPath
    )
  } finally {
    pendingWorktreeRemovals.clear()
    failedWorktreeRemovals.clear()
    await closeWorktreeRemovalRecords()
    await removeTree(scratch)
  }
})

const automaticModes = Object.entries({
  ran: ['approved', 'always', 'protected', 'local-only'],
  blocked: ['shutdown', 'pipe', 'record'],
  refused: ['dirty', 'late'],
  failed: ['timeout', 'failure'],
  unreadable: ['unreadable'],
  'not-approved': ['unapproved', 'run-both', 'revoked'],
  'changed-since-approval': ['changed'],
  'settings-changed': ['edited']
}).flatMap(([outcome, modes]) => modes.map((mode) => [mode, outcome]))

it.each(automaticModes)('automatic Git archive with %s trust or script', async (mode, outcome) => {
  if (
    (['timeout', 'protected'].includes(mode) && process.platform === 'win32') ||
    (['record', 'protected'].includes(mode) && process.getuid?.() === 0) ||
    ((mode === 'pipe' || mode === 'record') && process.platform !== 'linux')
  ) {
    return
  }
  const { scratch, repoPath, path, canonicalPath, repo } = await initReplacementFixture()
  const openMarkers = async () => {
    const fds = await readdir('/proc/self/fd').catch(() => [])
    const files = fds.map((fd) => readlink(`/proc/self/fd/${fd}`).catch(() => ''))
    const open = await Promise.all(files)
    return open.filter((file) => file.startsWith(scratch) && /\/\.git( \(deleted\))?$/.test(file))
  }
  const run = hookRunner.runHook
  const slow = mode === 'timeout' || mode === 'pipe' ? { timeoutMs: 3000 } : {}
  const hook = vi.spyOn(hookRunner, 'runHook')
  hook.mockImplementation(async (name, cwd, repo, root, runtime, options) => {
    expect(await openMarkers()).toHaveLength(process.platform === 'linux' ? 1 : 0)
    return run(name, cwd, repo, root, runtime, { ...options, ...slow })
  })
  const records = join(scratch, 'records')
  await mkdir(records)
  await loadWorktreeRemovalRecords(records)
  try {
    const scripts: Record<string, string> = {
      failure: 'echo db-down >&2\nexit 7',
      late: 'echo PRIVATE-MARKER >&2; echo failed > cleanup.log; exit 7',
      protected: 'chmod 755 data && echo shared >> ../marker',
      pipe: 'setsid sleep 60 & echo $! > ../pid; wait',
      record: 'mkdir blocked; touch blocked/file; echo PRIVATE-MARKER; exit 7',
      timeout:
        'trap "" TERM; echo $$ > ../pid; while test -d "$PWD"; do sleep 0.05; done; echo late > ../marker; sleep 5'
    }
    const script = scripts[mode] ?? 'echo shared >> ../marker'
    const yaml = `scripts:\n  archive: ${JSON.stringify(script)}\n`
    await writeFile(
      join(repoPath, 'orca.yaml'),
      ['local-only', 'unreadable'].includes(mode) ? `${yaml}bad: [\n` : yaml
    )
    const project: Repo = { ...repo }
    if (['edited', 'local-only', 'run-both', 'unreadable'].includes(mode)) {
      project.hookSettings = {
        ...getDefaultRepoHookSettings(),
        commandSourcePolicy: mode === 'edited' || mode === 'local-only' ? 'local-only' : 'run-both',
        scripts: { setup: '', archive: 'echo local >> ../marker' }
      }
    }
    const hash = createHash('sha256')
      .update(mode === 'changed' ? 'echo old' : script)
      .digest('hex')
    const trust =
      mode === 'always'
        ? withOrcaHookRepoAlwaysTrusted({}, repo.id, 1)
        : ['unapproved', 'run-both'].includes(mode)
          ? {}
          : withOrcaHookScriptConfirmed({}, repo.id, 'archive', hash, 1)
    let reads = 0
    const store = partialRuntimeStore({
      getRawUI: () => ({ trustedOrcaHooks: mode === 'revoked' && reads++ > 0 ? {} : trust }),
      getProjectGroups: () => [],
      getProjects: () => [],
      getProjectHostSetups: () => [],
      parts: {
        projects: {
          getProjectOwner: () => {
            if (mode === 'edited' && project.hookSettings) {
              project.hookSettings.scripts.archive = 'echo edited'
            }
            return undefined
          }
        }
      },
      getRepos: () => [project],
      getRepo: () => project,
      removeWorktreeMeta: () => {},
      setWorktreeMeta: (_target, meta) => mergeWorktreeMetaForWrite(undefined, meta)
    })
    const runtime = new OrcaRuntimeService(store)
    vi.spyOn(runtime.parts.queries, 'listTerminals').mockResolvedValue({
      terminals: [],
      totalCount: 0,
      truncated: false
    })
    // Only "record" has this folder. Protecting it here is late enough to get past the preflight.
    const protect = () => chmod(join(path, 'blocked'), 0o555).catch(() => {})
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: No terminal is running in this synthetic checkout.
    const provider = { listProcesses: () => protect().then(() => []) } as unknown as IPtyProvider
    vi.spyOn(runtime.parts.host, 'getLocalProvider').mockReturnValue(provider)
    const rpc = new RpcDispatcher({ runtime, methods: WORKTREE_METHODS })
    const remove = (flags: Record<string, unknown>) =>
      rpc.dispatch({
        id: 'rm',
        authToken: 'test',
        method: 'worktree.rm',
        params: {
          worktree: `path:${canonicalPath}`,
          force: true,
          allowUnverifiedPtyStop: true,
          waitForBackgroundRemoval: true,
          ...flags
        }
      })
    const unforced = { autoArchive: true, force: false, allowUnverifiedPtyStop: false }
    if (mode === 'failure') {
      expect(await remove({ runHooks: true })).toMatchObject({
        ok: false,
        error: { code: 'worktree_archive_hook_failed' }
      })
      expect(await readFile(join(path, '.git'), 'utf8')).toContain('gitdir:')
    }
    if (mode === 'unapproved') {
      for (const mixed of [
        { runHooks: true },
        { allowFailedArchiveHook: true },
        { approvedArchiveHash: hash }
      ]) {
        expect(await remove({ autoArchive: true, ...mixed })).toMatchObject({ ok: false })
      }
    }
    if (outcome === 'refused') {
      if (mode === 'dirty') {
        await writeFile(join(path, 'draft'), 'keep')
      }
      const refused = await remove(unforced)
      expect(refused).toMatchObject({
        ok: false,
        error: { message: expect.stringContaining('uncommitted') }
      })
      if (mode === 'dirty') {
        await expect(readFile(join(scratch, 'marker'))).rejects.toMatchObject({ code: 'ENOENT' })
      } else {
        expect(refused).toMatchObject({
          error: { message: expect.stringMatching(/archive.*exited 7/i) }
        })
        expect(JSON.stringify(refused)).not.toContain('PRIVATE-MARKER')
        expect(await readFile(join(path, 'cleanup.log'), 'utf8')).toContain('failed')
      }
      return
    }
    if (mode === 'shutdown') {
      // Use a fresh lifetime so closing it cannot stop other tests.
      const lifetime: typeof worktreeRemovalLifetime = Reflect.construct(
        worktreeRemovalLifetime.constructor,
        []
      )
      const acquire = vi
        .spyOn(worktreeRemovalLifetime, 'acquirePreparation')
        .mockImplementation(() => lifetime.acquirePreparation())
      hook.mockImplementationOnce(async () => {
        await lifetime.close()
        return { success: true, output: '' }
      })
      try {
        expect(await remove({ runHooks: true })).toMatchObject({
          ok: false,
          error: { message: expect.stringContaining('Orca is stopping') }
        })
        expect(await readFile(join(path, '.git'), 'utf8')).toContain('gitdir:')
      } finally {
        acquire.mockRestore()
      }
      return
    }
    if (mode === 'pipe') {
      try {
        expect(await remove({ autoArchive: true })).toMatchObject({
          ok: false,
          error: { message: expect.stringContaining('could not confirm') }
        })
        expect(await readFile(join(path, '.git'), 'utf8')).toContain('gitdir:')
      } finally {
        process.kill(Number(await readFile(join(scratch, 'pid'), 'utf8')), 'SIGKILL')
      }
      return
    }
    if (mode === 'record') {
      try {
        expect(await remove({ autoArchive: true })).toMatchObject({ ok: false })
        const saved = JSON.stringify([...failedWorktreeRemovals.values()])
        expect(saved).toContain('exited 7')
        expect(saved).not.toContain('PRIVATE-MARKER')
      } finally {
        const trash = failedWorktreeRemovals.get(`${repo.id}::${canonicalPath}`)?.trashPath
        await chmod(join(trash ?? path, 'blocked'), 0o755)
        failedWorktreeRemovals.clear()
      }
      return
    }
    if (mode === 'protected') {
      await mkdir(join(path, 'data'))
      await writeFile(join(path, 'data', '.gitignore'), '*')
      await chmod(join(path, 'data'), 0o555)
    }
    const reply = await remove(mode === 'protected' ? unforced : { autoArchive: true })
    expect(reply, reply.ok ? undefined : reply.error.message).toMatchObject({
      ok: true,
      result: { removed: true }
    })
    expect((await listWorktreesStrict(repoPath)).map((w) => w.path)).not.toContain(canonicalPath)
    if (mode === 'timeout') {
      expect(reply).toMatchObject({
        result: { archiveHookFailed: { output: expect.stringContaining('timed out') } }
      })
      const pid = Number(await readFile(join(scratch, 'pid'), 'utf8'))
      expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }))
      await expect(readFile(join(scratch, 'marker'))).rejects.toMatchObject({ code: 'ENOENT' })
      return
    }
    const marker = readFile(join(scratch, 'marker'), 'utf8')
    if (outcome === 'ran') {
      await expect(marker).resolves.toMatch(mode === 'local-only' ? /^local\s*$/ : /^shared\s*$/)
      expect(reply).toMatchObject({ result: { archiveHookRan: true } })
    } else {
      await expect(marker).rejects.toMatchObject({ code: 'ENOENT' })
      expect(reply).toMatchObject({
        result:
          outcome === 'failed'
            ? {
                archiveHookFailed: {
                  outcome: 'exited',
                  exitCode: 7,
                  output: expect.stringContaining('db-down')
                }
              }
            : { archiveHookSkipped: { reason: outcome } }
      })
      if (reply.ok) {
        expect(reply.result).not.toHaveProperty('archiveHookRan')
        expect(reply.result).not.toHaveProperty('archiveHookOverride')
      }
    }
  } finally {
    hook.mockRestore()
    expect(await openMarkers()).toEqual([])
    await chmod(join(path, 'data'), 0o755).catch(() => {})
    await closeWorktreeRemovalRecords()
    await removeTree(scratch)
  }
})
