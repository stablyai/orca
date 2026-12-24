import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Project, ProjectHostSetup } from '../../../../shared/project/project-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import {
  cleanupCompanionMembersForWorktree,
  materializeCompanionMembersForWorktree,
  resolveProjectPrimaryMembersForWorktree,
  type ResolvedWorktreeMember
} from './project-worktree-companion-members'

const tempDirs: string[] = []

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim()
}

async function initRepo(repoPath: string, files: Record<string, string>): Promise<void> {
  await fs.mkdir(repoPath, { recursive: true })
  git(repoPath, 'init', '-b', 'main')
  git(repoPath, 'config', 'user.email', 'test@orca.local')
  git(repoPath, 'config', 'user.name', 'Orca Test')
  await fs.writeFile(path.join(repoPath, '.gitignore'), '.env\n', 'utf8')
  git(repoPath, 'add', '.gitignore')
  git(repoPath, 'commit', '-m', 'init')
  for (const [rel, content] of Object.entries(files)) {
    await fs.writeFile(path.join(repoPath, rel), content, 'utf8')
  }
}

function member(name: string, sourcePath: string): ResolvedWorktreeMember {
  return { memberId: name, displayName: name, kind: 'git', sourcePath, segment: name }
}

function memberFolders(names: readonly string[]): string[] {
  const repos: Repo[] = names.map((displayName, index) => ({
    id: `repo-${index}`,
    path: path.resolve(`/repos/${index}`),
    displayName,
    badgeColor: '#000000',
    addedAt: 0
  }))
  const project: Project = {
    id: 'proj',
    displayName: 'proj',
    badgeColor: '#000000',
    sourceRepoIds: repos.map((repo) => repo.id),
    members: repos.map((repo) => ({
      id: repo.id,
      displayName: repo.displayName,
      kind: 'git',
      repoId: repo.id
    })),
    createdAt: 0,
    updatedAt: 0
  }
  const setup: ProjectHostSetup = {
    id: 'setup',
    projectId: 'proj',
    hostId: 'local',
    repoId: 'repo-0',
    path: repos[0].path,
    displayName: names[0],
    setupState: 'ready',
    setupMethod: 'legacy-repo',
    createdAt: 0,
    updatedAt: 0
  }
  const plan = resolveProjectPrimaryMembersForWorktree(
    {
      getProjects: () => [project],
      getProjectHostSetups: () => [setup],
      getRepos: () => repos,
      getRepo: (id) => repos.find((repo) => repo.id === id)
    },
    repos[0]
  )
  return plan ? [plan.anchor, ...plan.companions].map((entry) => entry.segment) : []
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})

describe('resolveProjectPrimaryMembersForWorktree', () => {
  it('names each repo folder after the repo, in any script', () => {
    expect(memberFolders(['商城', '后端', '接口-api', 'Café', 'Задача 1'])).toEqual([
      '商城',
      '后端',
      '接口-api',
      'Café',
      'Задача-1'
    ])
    expect(memberFolders(['my--repo', 'v1..2', 'web app', '???', '。。。'])).toEqual([
      'my--repo',
      'v1..2',
      'web-app',
      'member-4',
      'member-5'
    ])
  })

  it('keeps folders apart when names differ only in letter case, Unicode form or past the clamp', () => {
    expect(memberFolders(['ЗАДАЧА', 'задача', '한글', '한글'.normalize('NFD')])).toEqual([
      'ЗАДАЧА',
      'задача-2',
      '한글',
      `${'한글'.normalize('NFD')}-2`
    ])
    expect(memberFolders(['straße', 'strasse', 'STRAẞE', 'ﬁle', 'file'])).toEqual([
      'straße',
      'strasse-2',
      'STRAẞE-3',
      'ﬁle',
      'file-2'
    ])
    expect(memberFolders(['搜'.repeat(100), '搜'.repeat(101)])).toEqual([
      '搜'.repeat(80),
      `${'搜'.repeat(80)}-2`
    ])
  })
})

describe('materializeCompanionMembersForWorktree', () => {
  it.each([
    ['UTF-8', Buffer.from('.env\nnotes.txt\n')],
    ['Windows PowerShell 5.1 UTF-16', Buffer.from('\uFEFF.env\r\nnotes.txt\r\n', 'utf16le')]
  ])('copies gitignored entries of a %s .worktreeinclude', async (_encoding, includeFile) => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'orca-companion-')))
    tempDirs.push(root)
    const apiPath = path.join(root, 'api')
    const webPath = path.join(root, 'web')
    await initRepo(apiPath, {})
    await initRepo(webPath, {
      '.env': 'FROM=web\n',
      'notes.txt': 'not ignored\n'
    })
    await fs.writeFile(path.join(webPath, '.worktreeinclude'), includeFile)
    const taskRoot = path.join(root, 'task')
    const anchorCheckout = path.join(taskRoot, 'api')
    git(apiPath, 'worktree', 'add', '-b', 'feat/env', anchorCheckout)

    await materializeCompanionMembersForWorktree({
      plan: {
        projectId: 'proj',
        anchor: member('api', apiPath),
        companions: [member('web', webPath)]
      },
      taskRootPath: taskRoot,
      anchorCheckoutPath: anchorCheckout,
      branchName: 'feat/env'
    })

    expect(await fs.readFile(path.join(taskRoot, 'web', '.env'), 'utf8')).toBe('FROM=web\n')
    await expect(fs.lstat(path.join(taskRoot, 'web', 'notes.txt'))).rejects.toMatchObject({
      code: 'ENOENT'
    })
  })

  it('resolves a slashed member base override that exists only as a remote-tracking branch', async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'orca-companion-')))
    tempDirs.push(root)
    const apiPath = path.join(root, 'api')
    const upstreamPath = path.join(root, 'web-upstream')
    const webPath = path.join(root, 'web')
    await Promise.all([initRepo(apiPath, {}), initRepo(upstreamPath, {})])
    git(upstreamPath, 'checkout', '-b', 'feature/foo')
    git(upstreamPath, 'commit', '--allow-empty', '-m', 'feature')
    git(upstreamPath, 'checkout', 'main')
    git(root, 'clone', upstreamPath, webPath)
    const taskRoot = path.join(root, 'task')
    const anchorCheckout = path.join(taskRoot, 'api')
    git(apiPath, 'worktree', 'add', '-b', 'feat/x', anchorCheckout)

    const { members } = await materializeCompanionMembersForWorktree({
      plan: {
        projectId: 'proj',
        anchor: member('api', apiPath),
        companions: [{ ...member('web', webPath), defaultBaseBranch: 'main' }]
      },
      taskRootPath: taskRoot,
      anchorCheckoutPath: anchorCheckout,
      branchName: 'feat/x',
      memberBaseBranches: { web: 'feature/foo' }
    })

    const revParse = (cwd: string, ref: string): string =>
      execFileSync('git', ['rev-parse', ref], { cwd, encoding: 'utf8' }).trim()
    expect(revParse(path.join(taskRoot, 'web'), 'HEAD')).toBe(
      revParse(webPath, 'origin/feature/foo')
    )
    expect(members[1].baseRef).toBe('refs/remotes/origin/feature/foo')
  })

  it('rejects an unresolvable member base override and rolls back created companions', async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'orca-companion-')))
    tempDirs.push(root)
    const apiPath = path.join(root, 'api')
    const webPath = path.join(root, 'web')
    const docsPath = path.join(root, 'docs')
    await Promise.all([initRepo(apiPath, {}), initRepo(webPath, {}), initRepo(docsPath, {})])
    const taskRoot = path.join(root, 'task')
    const anchorCheckout = path.join(taskRoot, 'api')
    git(apiPath, 'worktree', 'add', '-b', 'feat/x', anchorCheckout)

    await expect(
      materializeCompanionMembersForWorktree({
        plan: {
          projectId: 'proj',
          anchor: member('api', apiPath),
          companions: [
            { ...member('web', webPath), defaultBaseBranch: 'main' },
            { ...member('docs', docsPath), defaultBaseBranch: 'main' }
          ]
        },
        taskRootPath: taskRoot,
        anchorCheckoutPath: anchorCheckout,
        branchName: 'feat/x',
        memberBaseBranches: { web: '  ', docs: 'typo-branch' }
      })
    ).rejects.toThrow('Base branch "typo-branch" was not found in project member "docs"')

    await expect(fs.lstat(path.join(taskRoot, 'web'))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(fs.lstat(path.join(taskRoot, 'docs'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(() => git(webPath, 'show-ref', '--verify', 'refs/heads/feat/x')).toThrow()
    expect(() => git(docsPath, 'show-ref', '--verify', 'refs/heads/feat/x')).toThrow()
  })
})

describe('cleanupCompanionMembersForWorktree', () => {
  async function createWorkspaces() {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'orca-companion-')))
    tempDirs.push(root)
    const apiPath = path.join(root, 'api')
    const webPath = path.join(root, 'web')
    await Promise.all([initRepo(apiPath, {}), initRepo(webPath, {})])
    const createWorkspace = async (branchName: string) => {
      const taskRoot = path.join(root, 'tasks', branchName)
      const anchorCheckoutPath = path.join(taskRoot, 'api')
      git(apiPath, 'worktree', 'add', '-b', branchName, anchorCheckoutPath)
      const { members } = await materializeCompanionMembersForWorktree({
        plan: {
          projectId: 'proj',
          anchor: member('api', apiPath),
          companions: [member('web', webPath)]
        },
        taskRootPath: taskRoot,
        anchorCheckoutPath,
        branchName
      })
      return {
        companion: members[1],
        checkout: path.join(taskRoot, 'web'),
        remove: (options: { force?: boolean; isRetry?: boolean } = {}) =>
          cleanupCompanionMembersForWorktree({
            taskFolderRoot: taskRoot,
            members,
            anchorCheckoutPath,
            deleteBranch: true,
            ...options
          })
      }
    }
    return { webPath, createWorkspace }
  }

  async function commit(cwd: string, content: string): Promise<string> {
    await fs.writeFile(path.join(cwd, 'work.txt'), content, 'utf8')
    git(cwd, 'add', 'work.txt')
    git(cwd, 'commit', '-m', content)
    return git(cwd, 'rev-parse', 'HEAD')
  }

  const savedBranches = (repoPath: string): string[] =>
    git(
      repoPath,
      'for-each-ref',
      '--format=%(refname) %(objectname)',
      'refs/heads/detached-*'
    ).split('\n')

  const expectRemoved = (checkout: string): Promise<void> =>
    expect(fs.lstat(checkout)).rejects.toMatchObject({ code: 'ENOENT' })

  it('saves commits only a detached companion HEAD holds, and adds no branch without any', async () => {
    const { webPath, createWorkspace } = await createWorkspaces()
    const deleteWorkspaceAfter = async (
      branchName: string,
      work: (checkout: string) => Promise<string>
    ): Promise<string> => {
      const { checkout, remove } = await createWorkspace(branchName)
      const head = await work(checkout)
      await remove()
      await expectRemoved(checkout)
      return head
    }
    await deleteWorkspaceAfter('idle', async (checkout) => git(checkout, 'checkout', '--detach'))
    const detached = await deleteWorkspaceAfter('detach', async (checkout) => {
      git(checkout, 'checkout', '--detach')
      return commit(checkout, 'made on a detached HEAD')
    })
    const rebasing = await deleteWorkspaceAfter('rebase', async (checkout) => {
      await commit(checkout, 'on the branch')
      await commit(webPath, 'on main')
      expect(() => git(checkout, 'rebase', 'main')).toThrow()
      return commit(checkout, 'made while the rebase is paused')
    })

    expect(savedBranches(webPath).toSorted()).toEqual(
      [detached, rebasing]
        .map((head) => `refs/heads/detached-web-${head.slice(0, 7)} ${head}`)
        .toSorted()
    )
  })

  it('keeps the checkout when Git refuses the branch, even forced, and saves it on retry', async () => {
    const { webPath, createWorkspace } = await createWorkspaces()
    const { checkout, remove } = await createWorkspace('locked')
    git(checkout, 'checkout', '--detach')
    const head = await commit(checkout, 'made on a detached HEAD')
    const branch = `detached-web-${head.slice(0, 7)}`
    const staleLock = path.join(webPath, '.git', 'refs', 'heads', `${branch}.lock`)
    await fs.writeFile(staleLock, '')

    await expect(remove({ force: true })).rejects.toThrow(`git branch <name> ${head}`)
    expect(git(checkout, 'rev-parse', 'HEAD')).toBe(head)

    await fs.rm(staleLock)
    await remove({ isRetry: true })
    await expectRemoved(checkout)
    expect(savedBranches(webPath)).toEqual([`refs/heads/${branch} ${head}`])
  })

  it('keeps a detached checkout and leaves a replacement source repository untouched', async () => {
    const { webPath, createWorkspace } = await createWorkspaces()
    const { checkout, companion, remove } = await createWorkspace('replaced')
    git(checkout, 'checkout', '--detach')
    const head = await commit(checkout, 'only in this checkout')
    const other = path.join(path.dirname(webPath), 'other')
    git(webPath, 'clone', '--local', '--no-hardlinks', webPath, other)
    git(other, 'cat-file', '-e', head)
    companion.sourcePath = other

    await expect(remove({ force: true })).rejects.toThrow(
      'Cannot verify that the companion repository'
    )
    expect(git(checkout, 'rev-parse', 'HEAD')).toBe(head)
    expect(git(other, 'branch', '--list', 'detached-*')).toBe('')
  })

  it('force-removes a companion whose HEAD names no readable commit', async () => {
    const { createWorkspace } = await createWorkspaces()
    const { checkout, remove } = await createWorkspace('unreadable')
    await fs.writeFile(
      path.join(git(checkout, 'rev-parse', '--absolute-git-dir'), 'HEAD'),
      'ref: refs/gone/head\n'
    )

    await remove({ force: true })
    await expectRemoved(checkout)
  })
})
