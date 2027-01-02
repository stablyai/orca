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

it('refuses a commit while git am is paused', async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'orca-paused-am-')))
  tempDirs.push(root)
  git(root, 'init', '-q', '-b', 'main')
  git(root, 'config', 'user.name', 'Test')
  git(root, 'config', 'user.email', 'test@example.invalid')
  const commitFile = async (content: string) => {
    await fs.writeFile(path.join(root, 'a.txt'), content)
    git(root, 'add', '.')
    git(root, 'commit', '-qm', content)
  }
  await commitFile('base')
  await commitFile('theirs')
  const patch = path.join(root, '.git', 'theirs.patch')
  await fs.writeFile(patch, gitOutput(root, 'format-patch', '-1', '--stdout'))
  git(root, 'reset', '-q', '--hard', 'HEAD~1')
  await commitFile('ours')
  expect(() => execFileSync('git', ['am', '-3', patch], { cwd: root, stdio: 'pipe' })).toThrow()
  await fs.writeFile(path.join(root, 'a.txt'), 'resolved')
  git(root, 'add', '.')
  const head = gitOutput(root, 'rev-parse', 'HEAD')

  await expect(
    commitCompanionMember({
      store: companionStore(root),
      worktreeId: 'task-ws',
      memberRootPath: root,
      message: 'resolved',
      expectedStatus: await readStatusToken(root)
    })
  ).rejects.toThrow('Finish or abort the git am in progress before committing.')
  expect(gitOutput(root, 'rev-parse', 'HEAD')).toBe(head)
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

it.skipIf(process.platform === 'win32')(
  'commits the deletion of a file whose folder a symlink replaced, leaving the moved copy alone',
  async () => {
    const parent = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'orca-linked-')))
    tempDirs.push(parent)
    const root = path.join(parent, 'web')
    git(parent, 'init', '-q', '-b', 'main', root)
    git(root, 'config', 'user.name', 'Test')
    git(root, 'config', 'user.email', 'test@example.invalid')
    await fs.mkdir(path.join(root, 'skills'))
    await fs.writeFile(path.join(root, 'skills', 'a.md'), 'a\n')
    await fs.writeFile(path.join(root, 'app.ts'), 'one\n')
    git(root, 'add', '.')
    git(root, 'commit', '-qm', 'init')
    await fs.rename(path.join(root, 'skills'), path.join(parent, 'shared'))
    await fs.symlink('../shared', path.join(root, 'skills'))
    await fs.writeFile(path.join(root, 'app.ts'), 'two\n')

    await commitCompanionMember({
      store: companionStore(root),
      worktreeId: 'task-ws',
      memberRootPath: root,
      message: 'share skills',
      expectedStatus: await readStatusToken(root),
      selectedPaths: ['app.ts', 'skills/a.md']
    })

    expect(gitOutput(root, 'show', '--no-renames', '--name-status', '--format=', 'HEAD')).toBe(
      'M\tapp.ts\nD\tskills/a.md\n'
    )
    expect(gitOutput(root, 'status', '--porcelain')).toBe('?? skills\n')
    expect(await fs.readFile(path.join(parent, 'shared', 'a.md'), 'utf8')).toBe('a\n')
  }
)

it.skipIf(process.platform === 'win32')(
  'stages nothing when Git refuses another file beside a folder a symlink replaced',
  async () => {
    const parent = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'orca-refused-')))
    tempDirs.push(parent)
    const root = path.join(parent, 'web')
    git(parent, 'init', '-q', '-b', 'main', root)
    git(root, 'config', 'user.name', 'Test')
    git(root, 'config', 'user.email', 'test@example.invalid')
    git(root, 'config', 'filter.refuse.clean', 'false')
    git(root, 'config', 'filter.refuse.required', 'true')
    await fs.mkdir(path.join(root, 'skills'))
    await fs.writeFile(path.join(root, 'skills', 'a.md'), 'a\n')
    await fs.writeFile(path.join(root, '.gitattributes'), 'refused.txt filter=refuse\n')
    git(root, 'add', '.')
    git(root, 'commit', '-qm', 'init')
    await fs.rename(path.join(root, 'skills'), path.join(parent, 'shared'))
    await fs.symlink('../shared', path.join(root, 'skills'))
    await fs.writeFile(path.join(root, 'refused.txt'), 'new\n')

    await expect(
      commitCompanionMember({
        store: companionStore(root),
        worktreeId: 'task-ws',
        memberRootPath: root,
        message: 'share skills',
        expectedStatus: await readStatusToken(root),
        selectedPaths: ['refused.txt', 'skills/a.md']
      })
    ).rejects.toThrow("clean filter 'refuse' failed")

    expect(gitOutput(root, 'diff', '--cached', '--name-status')).toBe('')
  }
)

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
