import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Project, ProjectHostSetup } from '#shared/project/project-types'
import type { Repo } from '#shared/repository/repo-types'
import {
  assertCompanionMembersCleanForRemoval,
  cleanupCompanionMembersForWorktree,
  materializeCompanionMembersForWorktree,
  resolveProjectPrimaryMembersForWorktree,
  type ResolvedWorktreeMember
} from './project-worktree-companion-members'
import { materializeTaskFolderAroundAnchor } from '../../../workspaces/creation/worktree-create-task-folder'
import { taskFolderAnchorBases } from './task-folder-remote-base'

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

  // Runs over a dozen real Git processes, which can take over 5 s on a busy Windows machine.
  it('a branch that existed before survives a failed create', async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'orca-companion-')))
    tempDirs.push(root)
    const [apiPath, webPath] = ['api', 'web'].map((name) => path.join(root, name))
    await Promise.all([initRepo(apiPath, {}), initRepo(webPath, {})])
    git(apiPath, 'checkout', '-b', 'old')
    git(apiPath, 'commit', '--allow-empty', '-m', 'work only on old')
    git(apiPath, 'checkout', 'main')
    const oldTip = git(apiPath, 'rev-parse', 'old')
    const taskRoot = path.join(root, 'task')
    const anchorCheckout = path.join(taskRoot, 'api')
    git(apiPath, 'worktree', 'add', '-b', 'feat/x', anchorCheckout)
    // What a post-checkout hook can do before the create goes on.
    git(anchorCheckout, 'checkout', 'old')

    await expect(
      materializeTaskFolderAroundAnchor(
        {
          repoPath: apiPath,
          checkoutPath: anchorCheckout,
          branchName: 'feat/x',
          checkoutExistingBranch: false,
          gitOptions: {}
        },
        {
          plan: {
            projectId: 'proj',
            anchor: member('api', apiPath),
            companions: [{ ...member('web', webPath), defaultBaseBranch: 'typo-branch' }]
          },
          taskRootPath: taskRoot,
          branchName: 'feat/x'
        }
      )
    ).rejects.toThrow('Base branch "typo-branch" was not found')

    await expect(fs.lstat(anchorCheckout)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(git(apiPath, 'rev-parse', '--verify', 'refs/heads/old')).toBe(oldTip)
  }, 30_000)

  // Runs dozens of real Git processes, which take over 5 s on a busy Windows machine.
  it('keeps a companion whose post-checkout hook fails, with the files the hook wrote', async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'orca-companion-')))
    tempDirs.push(root)
    const [webPath, apiPath, docsPath] = ['web', 'api', 'docs'].map((name) => path.join(root, name))
    await Promise.all([initRepo(webPath, {}), initRepo(apiPath, {}), initRepo(docsPath, {})])
    const hookPath = path.join(apiPath, '.git', 'hooks', 'post-checkout')
    await fs.mkdir(path.dirname(hookPath), { recursive: true })
    await fs.writeFile(hookPath, '#!/bin/sh\necho mine > .env\necho "hook failed" >&2\nexit 1\n', {
      mode: 0o755
    })
    const taskRoot = path.join(root, 'task')
    const anchorCheckout = path.join(taskRoot, 'web')
    git(webPath, 'worktree', 'add', '-b', 'feat/x', anchorCheckout)

    await expect(
      materializeCompanionMembersForWorktree({
        plan: {
          projectId: 'proj',
          anchor: member('web', webPath),
          companions: [member('docs', docsPath), member('api', apiPath)]
        },
        taskRootPath: taskRoot,
        anchorCheckoutPath: anchorCheckout,
        branchName: 'feat/x'
      })
    ).resolves.toMatchObject({
      members: { length: 3 },
      staleBaseWarning: expect.stringMatching(/^api: .*hook failed$/)
    })

    expect(await fs.readFile(path.join(taskRoot, 'api', '.env'), 'utf8')).toBe('mine\n')
  }, 30_000)

  // Runs dozens of real Git processes, which take over 5 s on a busy Windows machine.
  it('keeps a branch that another process creates between the check and the add', async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'orca-companion-')))
    tempDirs.push(root)
    const [apiPath, upstreamPath, webPath] = ['api', 'web-upstream', 'web'].map((name) =>
      path.join(root, name)
    )
    await Promise.all([initRepo(apiPath, {}), initRepo(upstreamPath, {})])
    git(root, 'clone', upstreamPath, webPath)
    // The base refresh runs after the branch check and before the add; its remote side makes the branch.
    const racer = path.join(root, 'racer.sh').replaceAll('\\', '/')
    await fs.writeFile(
      racer,
      `git -C "${webPath.replaceAll('\\', '/')}" branch --no-track feat/x refs/remotes/origin/main\nexit 1\n`
    )
    git(webPath, 'config', 'remote.origin.uploadpack', `sh "${racer}"`)
    const taskRoot = path.join(root, 'task')
    const anchorCheckout = path.join(taskRoot, 'api')
    git(apiPath, 'worktree', 'add', '-b', 'feat/x', anchorCheckout)

    await expect(
      materializeCompanionMembersForWorktree({
        plan: {
          projectId: 'proj',
          anchor: member('api', apiPath),
          companions: [{ ...member('web', webPath), defaultBaseBranch: 'main' }]
        },
        taskRootPath: taskRoot,
        anchorCheckoutPath: anchorCheckout,
        branchName: 'feat/x',
        refreshRemoteBase: true
      })
      // Git's own refusal, not Orca's earlier check.
    ).rejects.toThrow(/a branch named 'feat\/x' already exists/)

    expect(git(webPath, 'branch', '--list', '--format=%(refname:short)', 'feat/x')).toBe('feat/x')
  }, 30_000)

  it.each([
    [undefined, 'develop'],
    ['release/1', 'release/1']
  ])(
    'starts every repo from its chosen remote without a recorded default (base %s)',
    async (defaultBaseBranch, startsFrom) => {
      const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'orca-companion-')))
      tempDirs.push(root)
      const upstreamPath = path.join(root, 'upstream')
      const webPath = path.join(root, 'web')
      await initRepo(upstreamPath, {})
      git(root, 'clone', upstreamPath, webPath)
      for (const branch of ['release/1', 'develop']) {
        git(upstreamPath, 'checkout', '-b', branch)
        git(upstreamPath, 'commit', '--allow-empty', '-m', branch)
      }
      git(webPath, 'remote', 'add', 'upstream', upstreamPath)
      git(webPath, 'fetch', 'upstream')
      // Git 2.48 and later record it on fetch.
      git(webPath, 'update-ref', '--no-deref', '-d', 'refs/remotes/upstream/HEAD')
      const web = { ...member('web', webPath), defaultRemote: 'upstream', defaultBaseBranch }
      const expected = git(upstreamPath, 'rev-parse', startsFrom)

      const { anchorDefaultBase } = await taskFolderAnchorBases(webPath, web, {}, {})
      expect(git(webPath, 'rev-parse', `${anchorDefaultBase}`)).toBe(expected)

      const checkouts = path.join(root, 'task')
      await fs.mkdir(checkouts)
      await materializeCompanionMembersForWorktree({
        plan: { projectId: 'proj', anchor: member('api', upstreamPath), companions: [web] },
        taskRootPath: checkouts,
        anchorCheckoutPath: upstreamPath,
        branchName: 'feat/x'
      })
      expect(git(path.join(checkouts, 'web'), 'rev-parse', 'HEAD')).toBe(expected)
    }
  )

  it('keeps a typed base that the chosen remote does not have', async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'orca-companion-')))
    tempDirs.push(root)
    const upstreamPath = path.join(root, 'upstream')
    const webPath = path.join(root, 'web')
    await initRepo(upstreamPath, {})
    git(root, 'clone', upstreamPath, webPath)
    git(webPath, 'remote', 'add', 'upstream', upstreamPath)
    git(webPath, 'update-ref', 'refs/remotes/origin/feature/x', 'HEAD')
    const web = { ...member('web', webPath), defaultRemote: 'upstream' }

    expect(
      await taskFolderAnchorBases(
        webPath,
        web,
        { memberBaseBranches: { [web.memberId]: 'feature/x' } },
        {}
      )
    ).toEqual({ anchorOverrideBase: 'feature/x' })
  })

  it('uses a bare local base only when the chosen remote is known to lack it', async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'orca-companion-')))
    tempDirs.push(root)
    const originPath = path.join(root, 'origin')
    const webPath = path.join(root, 'web')
    await initRepo(originPath, {})
    git(root, 'clone', originPath, webPath)
    git(webPath, 'branch', 'local-work')
    const web = {
      ...member('web', webPath),
      defaultRemote: 'origin',
      defaultBaseBranch: 'local-work'
    }

    expect(await taskFolderAnchorBases(webPath, web, {}, {})).toEqual({
      anchorDefaultBase: 'local-work'
    })
    git(webPath, 'remote', 'set-url', 'origin', path.join(root, 'unreachable'))
    expect(await taskFolderAnchorBases(webPath, web, {}, {})).toEqual({
      anchorDefaultBase: 'origin/local-work'
    })
  })
})

describe('cleanupCompanionMembersForWorktree', () => {
  async function createWorkspaces() {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'orca-companion-')))
    tempDirs.push(root)
    const apiPath = path.join(root, 'api')
    const webPath = path.join(root, 'web')
    await Promise.all([initRepo(apiPath, {}), initRepo(webPath, {})])
    const createWorkspace = async (branchName: string, sourcePath = webPath) => {
      const taskRoot = path.join(root, 'tasks', branchName)
      const anchorCheckoutPath = path.join(taskRoot, 'api')
      git(apiPath, 'worktree', 'add', '-b', branchName, anchorCheckoutPath)
      const { members } = await materializeCompanionMembersForWorktree({
        plan: {
          projectId: 'proj',
          anchor: member('api', apiPath),
          companions: [member('web', sourcePath)]
        },
        taskRootPath: taskRoot,
        anchorCheckoutPath,
        branchName
      })
      const workspace = {
        taskFolderRoot: taskRoot,
        worktreeId: `api::${anchorCheckoutPath}`,
        members,
        anchorCheckoutPath
      }
      return {
        checkClean: () => assertCompanionMembersCleanForRemoval(workspace),
        companion: members[1],
        checkout: path.join(taskRoot, 'web'),
        remove: (options: { force?: boolean; isRetry?: boolean; deleteBranch?: boolean } = {}) =>
          cleanupCompanionMembersForWorktree({
            ...workspace,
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

  it('keeps a worktree that someone added inside an ignored folder of a companion', async () => {
    const { webPath, createWorkspace } = await createWorkspaces()
    const { checkClean, checkout, remove } = await createWorkspace('holds-worktree')
    await fs.writeFile(path.join(webPath, '.git', 'info', 'exclude'), '.worktrees/\n')
    const worktreesDir = path.join(checkout, '.worktrees')
    const nested = path.join(worktreesDir, 'agents', 'helper')
    git(checkout, 'worktree', 'add', '-b', 'helper', nested)
    const unsaved = path.join(nested, 'unsaved.txt')
    await fs.writeFile(unsaved, 'only copy')
    const refusal = `web contains another registered worktree: ${nested}`

    await expect(checkClean()).rejects.toThrow(refusal)
    await expect(remove({ force: true })).rejects.toThrow(refusal)
    expect(await fs.readFile(unsaved, 'utf8')).toBe('only copy')

    // Registered through a link, and unreadable at the moment.
    const alias = `${checkout}-alias`
    await fs.symlink(worktreesDir, alias, 'junction')
    const registration = path.join(webPath, '.git', 'worktrees', 'helper', 'gitdir')
    const registered = await fs.readFile(registration, 'utf8')
    await fs.writeFile(registration, `${alias}/agents/helper/.git\n`)
    await fs.chmod(worktreesDir, 0)
    try {
      await expect(remove({ force: true })).rejects.toThrow(
        'web contains another registered worktree:'
      )
    } finally {
      await fs.chmod(worktreesDir, 0o755)
      await fs.writeFile(registration, registered)
    }
    expect(await fs.readFile(unsaved, 'utf8')).toBe('only copy')

    // Neither an entry without its folder nor one moved outside with a link left behind is at risk.
    const gone = path.join(checkout, '.worktrees', 'gone')
    git(checkout, 'worktree', 'add', '-b', 'gone', gone)
    await fs.rm(gone, { recursive: true })
    const outside = `${checkout}-helper`
    await fs.rename(nested, outside)
    await fs.symlink(outside, nested, 'junction')
    await remove({ force: true })
    await expectRemoved(checkout)
    expect(await fs.readFile(path.join(outside, 'unsaved.txt'), 'utf8')).toBe('only copy')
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

  it.each(['direct', 'linked'])(
    'recognizes a companion removed through Git with a %s source',
    async (kind) => {
      const { webPath, createWorkspace } = await createWorkspaces()
      const source = kind === 'linked' ? `${webPath}-link` : webPath
      if (kind === 'linked') {
        await fs.symlink(webPath, source, 'junction')
      }
      const { checkout, checkClean, remove } = await createWorkspace('retired', source)
      git(webPath, 'worktree', 'remove', checkout)
      await expect(checkClean()).rejects.toThrow('Could not verify git status')
      git(webPath, 'branch', '-d', 'retired')
      const before = git(webPath, 'worktree', 'list', '--porcelain')
      await checkClean()
      await remove({ deleteBranch: false })
      expect(git(webPath, 'worktree', 'list', '--porcelain')).toBe(before)
      expect(git(webPath, 'branch', '--format=%(refname:short)')).toBe('main')
    }
  )

  it('refuses a stale registration until the source repository is deleted', async () => {
    const { webPath, createWorkspace } = await createWorkspaces()
    const { checkout, companion, checkClean, remove } = await createWorkspace('erased')
    await fs.rm(checkout, { recursive: true })
    const expectRefused = async () => {
      await expect(checkClean()).rejects.toThrow('Could not verify git status')
      await expect(remove()).rejects.toThrow('Missing companion checkout')
    }

    await expectRefused()
    companion.sourcePath = path.join(path.dirname(webPath), 'unmounted-drive', 'web')
    await expectRefused()
    companion.sourcePath = webPath
    await fs.rm(webPath, { recursive: true })
    await checkClean()
    await remove()
  })
})
