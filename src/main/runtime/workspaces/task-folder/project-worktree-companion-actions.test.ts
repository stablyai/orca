import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { collectMultiRepoWorkspaceStatus } from '../source-control/multi-repo-status-aggregator'
import {
  commitCompanionMember,
  getCompanionFileDiff,
  pushCompanionMember
} from './project-worktree-companion-actions'
import type * as TaskFolderGit from './task-folder-git'
import { companionStore, git } from './project-worktree-companion.test-fixture'

const forgeRemote = vi.hoisted(() => {
  const state: { url: string | null } = { url: null }
  return state
})

// Why: pushes go to a local bare repository, so the forge URL is reported in its place.
vi.mock('./task-folder-git', async (importOriginal) => {
  const actual = await importOriginal<typeof TaskFolderGit>()
  return {
    ...actual,
    runTaskFolderGit: (cwd: string, args: readonly string[]) =>
      forgeRemote.url !== null && args[0] === 'remote' && args[1] === 'get-url'
        ? Promise.resolve(`${forgeRemote.url}\n`)
        : actual.runTaskFolderGit(cwd, args)
  }
})

const tempDirs: string[] = []

afterEach(async () => {
  forgeRemote.url = null
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})

function gitOutput(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' })
}

async function readStatusToken(root: string) {
  const { repositories } = await collectMultiRepoWorkspaceStatus({ workspaceRoot: root })
  return repositories[0]?.statusToken
}

it('refuses a stale commit before touching the index and stages only reviewed literal paths', async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'orca-reviewed-')))
  tempDirs.push(root)
  git(root, 'init', '-q', '-b', 'main')
  git(root, 'config', 'user.name', 'Test')
  git(root, 'config', 'user.email', 'test@example.invalid')
  git(root, 'commit', '--allow-empty', '-qm', 'init')
  await fs.writeFile(path.join(root, '[a].txt'), 'reviewed')
  const args = {
    store: companionStore(root),
    worktreeId: 'task-ws',
    memberRootPath: root,
    message: 'reviewed',
    expectedStatus: await readStatusToken(root)
  }
  await fs.writeFile(path.join(root, 'a.txt'), 'late')
  await expect(commitCompanionMember(args)).rejects.toThrow('Repository changed')
  expect(gitOutput(root, 'diff', '--cached', '--name-only')).toBe('')
  await commitCompanionMember({
    ...args,
    expectedStatus: await readStatusToken(root),
    selectedPaths: ['[a].txt']
  })
  expect(gitOutput(root, 'ls-tree', '--name-only', 'HEAD')).toBe('[a].txt\n')
  expect(gitOutput(root, 'status', '--porcelain')).toBe('?? a.txt\n')
})

function diffHeaders(diff: string): string[] {
  return diff.split('\n').filter((line) => line.startsWith('diff --git '))
}

it('diffs a bracketed path literally instead of as a glob', async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'orca-companion-diff-')))
  tempDirs.push(root)
  const pagesDir = path.join(root, 'pages')
  await fs.mkdir(pagesDir)
  git(root, 'init', '-q', '-b', 'main')
  // `pages/[id].tsx` as a glob also matches these single-character siblings.
  const files = ['[id].tsx', 'i.tsx', 'd.tsx']
  for (const name of files) {
    await fs.writeFile(path.join(pagesDir, name), 'base\n')
  }
  git(root, 'add', '.')
  git(root, 'commit', '-qm', 'init')
  for (const name of files) {
    await fs.writeFile(path.join(pagesDir, name), 'staged\n')
  }
  git(root, 'add', '.')
  for (const name of files) {
    await fs.writeFile(path.join(pagesDir, name), 'unstaged\n')
  }

  const { diff } = await getCompanionFileDiff({
    store: companionStore(root),
    worktreeId: 'task-ws',
    memberRootPath: root,
    filePath: 'pages/[id].tsx'
  })

  const [staged = '', unstaged = ''] = diff.split('=== Unstaged (not in commit) ===')
  const expectedHeader = 'diff --git a/pages/[id].tsx b/pages/[id].tsx'
  expect(diffHeaders(staged)).toEqual([expectedHeader])
  expect(diffHeaders(unstaged)).toEqual([expectedHeader])
  expect(staged).toContain('+staged')
  expect(unstaged).toContain('+unstaged')
})

it.skipIf(process.platform === 'win32')(
  'previews an untracked symlink without reading its target',
  async () => {
    const parent = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), 'orca-companion-link-'))
    )
    tempDirs.push(parent)
    const root = path.join(parent, 'repo')
    await fs.mkdir(root)
    git(root, 'init', '-q', '-b', 'main')
    await fs.writeFile(path.join(parent, 'outside'), 'private contents')
    await fs.symlink('../outside', path.join(root, 'shortcut'))
    const { diff } = await getCompanionFileDiff({
      store: companionStore(root),
      worktreeId: 'task-ws',
      memberRootPath: root,
      filePath: 'shortcut',
      untracked: true
    })
    expect(diff).toBe('--- /dev/null\n+++ b/shortcut\n+../outside')
  }
)

// Windows treats a backslash as a separator, so a literal-backslash name cannot exist there.
it.skipIf(process.platform === 'win32')(
  'diffs a POSIX file name containing a literal backslash',
  async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'orca-companion-diff-')))
    tempDirs.push(root)
    git(root, 'init', '-q', '-b', 'main')
    const literalName = 'docs\\guide.ts'
    await fs.writeFile(path.join(root, literalName), 'one\ntwo\n')

    const { diff } = await getCompanionFileDiff({
      store: companionStore(root),
      worktreeId: 'task-ws',
      memberRootPath: root,
      filePath: literalName,
      untracked: true
    })

    expect(diff).toContain(`+++ b/${literalName}`)
    expect(diff).toContain('+one')
  }
)

it.each([
  { name: 'a branch no other ref shares', tag: null },
  // `rev-parse --abbrev-ref HEAD` prints `heads/release` here.
  { name: 'a branch a tag shares its name with', tag: 'release' }
])('pushes $name to the remote branch of the same name', async ({ tag }) => {
  const parent = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'orca-companion-push-')))
  tempDirs.push(parent)
  const remote = path.join(parent, 'remote.git')
  const root = path.join(parent, 'web')
  git(parent, 'init', '-q', '--bare', remote)
  git(parent, 'init', '-q', '-b', 'release', root)
  git(root, 'commit', '-q', '--allow-empty', '-m', 'init')
  git(root, 'remote', 'add', 'origin', remote)
  if (tag) {
    git(root, 'tag', tag)
  }

  const expectedStatus = await readStatusToken(root)
  git(root, 'checkout', '-qb', 'other')
  await expect(
    pushCompanionMember({
      store: companionStore(root),
      worktreeId: 'task-ws',
      memberRootPath: root,
      expectedStatus
    })
  ).rejects.toThrow('Repository changed')
  git(root, 'switch', 'release')
  const result = await pushCompanionMember({
    expectedStatus,
    store: companionStore(root),
    worktreeId: 'task-ws',
    memberRootPath: root
  })

  expect(result.branch).toBe('release')
  expect(gitOutput(remote, 'for-each-ref', '--format=%(refname)', 'refs/heads/')).toBe(
    'refs/heads/release\n'
  )
  expect(gitOutput(root, 'rev-parse', '--symbolic-full-name', 'release@{upstream}')).toBe(
    'refs/remotes/origin/release\n'
  )
})

it.each([
  {
    name: 'a GitLab group named _git',
    remoteUrl: 'https://gitlab.example.com/platform/_git/web.git',
    expected:
      'https://gitlab.example.com/platform/_git/web/-/merge_requests/new?merge_request[source_branch]=release'
  },
  {
    name: 'a Bitbucket path containing _git',
    remoteUrl: 'https://bitbucket.example.com/scm/_git/web.git',
    expected: 'https://bitbucket.example.com/scm/_git/web/pull-requests/new?source=release'
  },
  {
    name: 'an Azure DevOps SSH remote',
    remoteUrl: 'git@ssh.dev.azure.com:v3/contoso/Fabrikam/web',
    expected: 'https://dev.azure.com/contoso/Fabrikam/_git/web/pullrequestcreate?sourceRef=release'
  }
])('opens the create-PR page for $name', async ({ remoteUrl, expected }) => {
  const parent = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'orca-companion-push-')))
  tempDirs.push(parent)
  const remote = path.join(parent, 'remote.git')
  const root = path.join(parent, 'web')
  git(parent, 'init', '-q', '--bare', remote)
  git(parent, 'init', '-q', '-b', 'release', root)
  git(root, 'commit', '-q', '--allow-empty', '-m', 'init')
  git(root, 'remote', 'add', 'origin', remote)
  forgeRemote.url = remoteUrl

  const result = await pushCompanionMember({
    expectedStatus: await readStatusToken(root),
    store: companionStore(root),
    worktreeId: 'task-ws',
    memberRootPath: root
  })

  expect(result.compareUrl).toBe(expected)
})

it('binds the reviewed task lease to both the remote branch and the reviewed tip', async () => {
  const parent = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'orca-task-lease-')))
  tempDirs.push(parent)
  const remote = path.join(parent, 'remote.git')
  const root = path.join(parent, 'web')
  git(parent, 'init', '-q', '--bare', remote)
  git(parent, 'init', '-q', '-b', 'topic', root)
  git(root, 'remote', 'add', 'origin', remote)
  git(root, 'commit', '-q', '--allow-empty', '-m', 'reviewed')
  const upstreamOid = git(root, 'rev-parse', 'HEAD').trim()
  git(root, 'commit', '-q', '--allow-empty', '-m', 'teammate')
  git(root, 'push', '-qu', 'origin', 'topic')
  git(root, 'reset', '--hard', upstreamOid)
  git(root, 'commit', '-q', '--allow-empty', '-m', 'local')

  const push = async (upstreamName: string, oid: string) =>
    pushCompanionMember({
      store: companionStore(root),
      worktreeId: 'task-ws',
      memberRootPath: root,
      expectedStatus: await readStatusToken(root),
      forceWithLease: { upstreamName, upstreamOid: oid }
    })

  await expect(push('origin/topic', upstreamOid)).rejects.toThrow()
  const current = git(remote, 'rev-parse', 'topic').trim()
  git(root, 'branch', 'origin/topic', upstreamOid)
  await expect(push('remotes/origin/topic', upstreamOid)).rejects.toThrow()
  git(root, 'remote', 'add', 'remotes', remote)
  await expect(push('remotes/origin/topic', current)).rejects.toThrow()
  expect(git(remote, 'log', '-1', '--format=%s', 'topic').trim()).toBe('teammate')
  git(root, 'remote', 'remove', 'remotes')

  const other = path.join(parent, 'other.git')
  git(parent, 'clone', '-q', '--bare', remote, other)
  git(root, 'remote', 'add', 'remotes/origin', other)
  git(root, 'config', 'branch.topic.pushRemote', 'remotes/origin')
  await expect(push('remotes/origin/topic', current)).rejects.toThrow()
  expect(git(other, 'rev-parse', 'topic').trim()).toBe(current)

  git(root, 'config', '--unset', 'branch.topic.pushRemote')
  git(root, 'remote', 'remove', 'remotes/origin')
  await push('remotes/origin/topic', current)
  expect(git(remote, 'log', '-1', '--format=%s', 'topic').trim()).toBe('local')
})
