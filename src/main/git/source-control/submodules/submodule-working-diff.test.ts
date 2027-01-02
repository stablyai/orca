import { chmod, mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { GitStatusResult } from '#shared/git/status/git-status-types'
import { removeTree } from '#shared/file-write/windows-transient-lock-removal'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { resolveAuthorizedPath } from '../../../filesystem/access/filesystem-auth'
import { RuntimeGitStatusCommands } from '../../../runtime/integrations/git/runtime-git-status-commands'
import type { RpcContext } from '../../../runtime/rpc/core'
import { GIT_STATUS_METHODS } from '../../../runtime/rpc/methods/source-control/git/git-status-methods'
import { getDiff } from '../diffs/file-diff'
import { getSubmoduleStatus } from './submodule-status'
import { attachLineStats } from '../status/status-line-stats'

installRealWorkerThreadChildProcesses()

let root: string
let parent: string
let child: string
const git = (cwd: string, args: string[]) => gitExecFileAsync(args, { cwd })
const commit = (cwd: string, message: string) =>
  git(cwd, [
    '-c',
    'user.name=Submodule Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    '-c',
    'commit.gpgsign=false',
    '-c',
    'core.hooksPath=.git/hooks',
    'commit',
    '-qm',
    message
  ])

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-submodule-working-diff-'))
  const origin = join(root, 'origin')
  parent = join(root, 'parent')
  child = join(parent, 'vendor')
  await mkdir(origin)
  await mkdir(parent)
  await git(origin, ['init', '-q'])
  await writeFile(join(origin, 'range.txt'), 'range A\n')
  await writeFile(join(origin, 'working.txt'), 'working baseline\n')
  await writeFile(join(origin, 'deleted.txt'), 'delete baseline\n')
  await git(origin, ['add', '.'])
  await commit(origin, 'A')
  await git(parent, ['init', '-q'])
  await git(parent, [
    '-c',
    'protocol.file.allow=always',
    'submodule',
    'add',
    '-q',
    origin,
    'vendor'
  ])
  await commit(parent, 'record A')
  await writeFile(join(child, 'range.txt'), 'range B\n')
  await git(child, ['add', '.'])
  await commit(child, 'B')
})

afterEach(async () => {
  if (root) {
    await removeTree(root)
  }
})

it('shows actual child edits and deletions after the submodule HEAD moves', async () => {
  await writeFile(join(child, 'range.txt'), 'range local edit\n')
  await writeFile(join(child, 'working.txt'), 'working local edit\n')
  await writeFile(join(child, 'new.txt'), 'new local file\n')
  await rm(join(child, 'deleted.txt'))
  const status = await getSubmoduleStatus(parent, 'vendor', { includeLineStats: false })
  expect(status.entries.map((entry) => entry.path).sort()).toEqual([
    'deleted.txt',
    'new.txt',
    'range.txt',
    'working.txt'
  ])
  const changes = await Promise.all(
    status.entries.map(async (entry) => {
      const diff = await getDiff(parent, `vendor/${entry.path}`, false)
      return [entry.path, [diff.originalContent, diff.modifiedContent]]
    })
  )
  expect(Object.fromEntries(changes)).toEqual({
    'range.txt': ['range A\n', 'range local edit\n'],
    'working.txt': ['working baseline\n', 'working local edit\n'],
    'new.txt': ['', 'new local file\n'],
    'deleted.txt': ['delete baseline\n', '']
  })
})

it('leaves files out that differ only between the two submodule commits', async () => {
  await writeFile(join(child, 'working.txt'), 'working local edit\n')
  const status = await getSubmoduleStatus(parent, 'vendor', { uncommittedOnly: true })
  expect(status.entries.map((entry) => entry.path)).toEqual(['working.txt'])
})

/** Asks through the real path check, in a project at `path` that may lie in a bigger repository. */
async function askAsPhone(path: string, submodulePath: string): Promise<GitStatusResult> {
  const store = {
    getRepos: () => [{ id: 'r', path, displayName: 'r' }],
    getSettings: () => ({}),
    getAllWorktreeMeta: () => ({}),
    getProjects: () => [],
    getFolderWorkspaces: () => [],
    getProjectGroups: () => []
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the read uses only these members.
  const runtime = new RuntimeGitStatusCommands({
    resolveRuntimeGitTarget: async () => ({ worktree: { path }, executionHostId: 'local' }),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: path checks read only the catalog.
    authorizePath: (target: string) => resolveAuthorizedPath(target, store as never)
  } as never)
  const method = GIT_STATUS_METHODS.find(({ name }) => name === 'git.submoduleStatus')
  const params = { worktree: 'id:w', submodulePath, uncommittedOnly: false }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these context fields.
  const phone = { runtime, clientKind: 'mobile' } as unknown as RpcContext
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler answers with a status.
  return (await method?.handler(params as never, phone as never)) as GitStatusResult
}

it('gives a phone only the uncommitted changes, whatever it asks for', async () => {
  await writeFile(join(child, 'working.txt'), 'working local edit\n')
  expect(await askAsPhone(parent, 'vendor')).toMatchObject({ entries: [{ path: 'working.txt' }] })
})

it('gives a phone no file names from outside the project', async () => {
  await writeFile(join(child, 'working.txt'), 'working local edit\n')
  const project = join(parent, 'project')
  await mkdir(join(project, 'plain'), { recursive: true })
  await mkdir(join(project, 'nested'))
  await writeFile(join(parent, 'secret-name.txt'), 'x\n')
  await git(project, ['init', '-q', 'own'])
  await writeFile(join(project, 'own', 'mine.txt'), 'x\n')
  await symlink(child, join(project, 'out'), 'junction')
  await symlink(child, join(project, 'nested', 'out'), 'junction')
  await symlink(join(project, 'own'), join(project, 'back'), 'junction')
  const names = async (path: string) =>
    (await askAsPhone(project, path)).entries.map((entry) => entry.path)

  for (const path of ['out', 'nested/out', 'plain', '../vendor', 'plain/../../vendor']) {
    expect(await names(path), path).toEqual([])
  }
  expect(await names('own')).toEqual(['mine.txt'])
  expect(await names('back')).toEqual(['mine.txt'])

  await rename(join(project, 'own'), join(project, 'moved'))
  await symlink(child, join(project, 'own'), 'junction')
  expect(await names('own')).toEqual([])
})

it('keeps the rename source when a conflict replaces the submodule range row', async () => {
  await git(child, ['mv', 'range.txt', 'moved.txt'])
  await commit(child, 'rename')
  await git(child, ['checkout', '-qb', 'incoming'])
  await writeFile(join(child, 'moved.txt'), 'incoming\n')
  await git(child, ['add', 'moved.txt'])
  await commit(child, 'incoming')
  await git(child, ['checkout', '-q', '-'])
  await writeFile(join(child, 'moved.txt'), 'range A\nours\n')
  await git(child, ['add', 'moved.txt'])
  await commit(child, 'ours')
  await expect(
    git(child, [
      '-c',
      'user.name=Submodule Fixture',
      '-c',
      'user.email=fixture@example.invalid',
      'merge',
      '--no-commit',
      'incoming'
    ])
  ).rejects.toMatchObject({ code: 1 })

  await writeFile(join(child, 'moved.txt'), 'partial resolution\n')
  const status = await getSubmoduleStatus(parent, 'vendor', { includeLineStats: false })
  expect(status.entries).toMatchObject([
    {
      path: 'moved.txt',
      oldPath: 'range.txt',
      area: 'unstaged',
      conflictKind: 'both_modified',
      conflictStatus: 'unresolved'
    }
  ])
  const [entry] = status.entries
  expect(
    await getDiff(parent, `vendor/${entry.path}`, false, false, {
      oldPath: `vendor/${entry.oldPath}`
    })
  ).toMatchObject({ originalContent: 'range A\n', modifiedContent: 'partial resolution\n' })
})

it('shows the checked-out commit, not a deletion, for a changed file outside the sparse checkout', async () => {
  await mkdir(join(child, 'keep'))
  await writeFile(join(child, 'keep', 'k.txt'), 'k\n')
  await git(child, ['add', '.'])
  await commit(child, 'C')
  await git(child, ['sparse-checkout', 'set', '--no-cone', '/keep/', '/deleted.txt'])
  await rm(join(child, 'deleted.txt'))
  expect(await getDiff(parent, 'vendor/range.txt', false)).toMatchObject({
    originalContent: 'range A\n',
    modifiedContent: 'range B\n',
    modifiedFromCommit: true
  })
  expect(await getDiff(parent, 'vendor/deleted.txt', false)).toMatchObject({
    originalContent: 'delete baseline\n',
    modifiedContent: ''
  })
})

it('uses the child-relative rename source for the index and both sides of a gitlink move', async () => {
  const source = { oldPath: 'vendor/working.txt' }
  const path = 'vendor/moved.txt'
  await git(child, ['mv', 'working.txt', 'moved.txt'])
  const staged = { originalContent: 'working baseline\n', modifiedContent: 'working baseline\n' }
  expect(await getDiff(parent, path, true, false, source)).toMatchObject(staged)

  await commit(child, 'rename working.txt')
  await writeFile(join(child, 'moved.txt'), 'local edit\n')
  expect(await getDiff(parent, path, false, false, source)).toMatchObject({
    originalContent: 'working baseline\n',
    modifiedContent: 'local edit\n'
  })
  await git(parent, ['add', 'vendor'])
  expect(await getDiff(parent, path, true, false, source)).toMatchObject(staged)

  // Tabs left open still name the old path after the parent records the rename.
  await commit(parent, 'record rename')
  expect(await getDiff(parent, path, true, false, source)).toMatchObject(staged)

  // An unrelated file may then take the old name.
  await writeFile(join(child, 'working.txt'), 'unrelated\n')
  await git(child, ['add', 'working.txt'])
  await commit(child, 'reuse working.txt')
  await git(parent, ['add', 'vendor'])
  await commit(parent, 'record reuse')
  expect(await getDiff(parent, path, true, false, source)).toMatchObject(staged)
  await git(child, ['add', '.'])
  await commit(child, 'local edit')
  const edited = { originalContent: 'working baseline\n', modifiedContent: 'local edit\n' }
  expect(await getDiff(parent, path, false, false, source)).toMatchObject(edited)
  await git(parent, ['add', 'vendor'])
  expect(await getDiff(parent, path, true, false, source)).toMatchObject(edited)
})

it('does not show a deletion for a rename staged only in the child under a staged gitlink', async () => {
  await git(child, ['mv', 'working.txt', 'moved.txt'])
  await git(parent, ['add', 'vendor'])
  expect(
    await getDiff(parent, 'vendor/moved.txt', true, false, { oldPath: 'vendor/working.txt' })
  ).toMatchObject({ originalContent: '', modifiedContent: '' })
})

it("compares with the child's own HEAD, not a moved parent gitlink, when asked", async () => {
  expect(
    await getDiff(parent, 'vendor/range.txt', false, true, { stagedInSubmodule: true })
  ).toMatchObject({ originalContent: 'range B\n', modifiedContent: 'range B\n' })
})

it('reads the child index separately from a staged parent gitlink for the same path', async () => {
  await git(parent, ['add', 'vendor'])
  await writeFile(join(child, 'range.txt'), 'staged in child\n')
  await git(child, ['add', 'range.txt'])
  await writeFile(join(child, 'range.txt'), 'working copy\n')

  const path = 'vendor/range.txt'
  const [recorded, staged, working] = await Promise.all([
    getDiff(parent, path, true),
    getDiff(parent, path, true, false, { stagedInSubmodule: true }),
    getDiff(parent, path, false)
  ])
  expect(recorded).toMatchObject({ originalContent: 'range A\n', modifiedContent: 'range B\n' })
  expect(staged).toMatchObject({
    originalContent: 'range B\n',
    modifiedContent: 'staged in child\n'
  })
  expect(working).toMatchObject({
    originalContent: 'staged in child\n',
    modifiedContent: 'working copy\n'
  })
})

it('keeps a staged parent gitlink diff at its recorded commit', async () => {
  await git(parent, ['add', '--', 'vendor'])
  await writeFile(join(child, 'range.txt'), 'range local edit\n')
  expect(await getDiff(parent, 'vendor/range.txt', true)).toMatchObject({
    kind: 'text',
    originalContent: 'range A\n',
    modifiedContent: 'range B\n'
  })
})

it.skipIf(process.platform === 'win32')(
  'marks a local symlink so its target path is never saved over the target file',
  async () => {
    await rm(join(child, 'range.txt'))
    await symlink('working.txt', join(child, 'range.txt'))
    expect(await getDiff(parent, 'vendor/range.txt', false)).toMatchObject({
      kind: 'text',
      originalContent: 'range A\n',
      modifiedContent: 'working.txt',
      modifiedIsSymlink: true
    })
  }
)

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'reports an unreadable working file without presenting its contents as deleted',
  async () => {
    const file = join(child, 'range.txt')
    await writeFile(file, 'range local edit\n')
    await chmod(file, 0o000)
    try {
      await expect(getDiff(parent, 'vendor/range.txt', false)).rejects.toThrow(
        'Could not read range.txt.'
      )
    } finally {
      await chmod(file, 0o644)
    }
    expect(await getDiff(parent, 'vendor/range.txt', false)).toMatchObject({
      kind: 'text',
      originalContent: 'range A\n',
      modifiedContent: 'range local edit\n'
    })
    await rm(file)
    expect(await getDiff(parent, 'vendor/range.txt', false)).toMatchObject({
      kind: 'text',
      originalContent: 'range A\n',
      modifiedContent: ''
    })
  }
)

it('reports an unreadable commit range apart from the complete working rows', async () => {
  const missingCommit = '1'.repeat(40)
  await git(parent, ['update-index', '--cacheinfo', `160000,${missingCommit},vendor`])
  await writeFile(join(child, 'working.txt'), 'working local edit\n')
  const edited = await getSubmoduleStatus(parent, 'vendor', { includeLineStats: false })
  expect(edited.entries.map((entry) => entry.path)).toEqual(['working.txt'])
  expect(edited.submoduleRangeReadError).toContain(missingCommit)

  await git(child, ['checkout', '-q', '--', 'working.txt'])
  const reverted = await getSubmoduleStatus(parent, 'vendor', { includeLineStats: false })
  expect(reverted.entries).toEqual([])
  expect(reverted.readError).toBeUndefined()
  expect(reverted.submoduleRangeReadError).toContain(missingCommit)
  const staged = await getSubmoduleStatus(parent, 'vendor', { staged: true })
  expect(staged.readError).toContain(missingCommit)
})

it('leaves no unhandled error when a line count with a changed submodule is cancelled', async () => {
  const unhandled: unknown[] = []
  const record = (error: unknown) => unhandled.push(error)
  process.on('unhandledRejection', record)
  try {
    await attachLineStats(
      parent,
      [
        {
          path: 'vendor',
          status: 'modified',
          area: 'unstaged',
          submodule: { commitChanged: true, trackedChanges: false, untrackedChanges: false }
        }
      ],
      { signal: AbortSignal.abort() }
    ).catch(() => {})
    await new Promise((resolve) => setImmediate(resolve))
  } finally {
    process.off('unhandledRejection', record)
  }
  expect(unhandled).toEqual([])
})
