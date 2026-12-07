import { execFile, execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { hasConfiguredBranchPushTarget } from '../../../shared/git/remotes/git-configured-branch-target'
import { resolveConfiguredGitPushTarget } from '../../../shared/git/remotes/git-push-target-resolution'
import { pushCompanionMember } from '../../runtime/workspaces/task-folder/project-worktree-companion-actions'
import { gitPush } from './remote'

const execFileAsync = promisify(execFile)

describe('Push target guard for branches tracking upstream/base remotes (real Git)', () => {
  const tempPaths: string[] = []

  afterEach(() => {
    vi.unstubAllEnvs()
    for (const path of tempPaths.splice(0)) {
      rmSync(path, { recursive: true, force: true })
    }
  })

  function createMultiRemoteRepo() {
    const root = mkdtempSync(join(tmpdir(), 'orca-push-upstream-guard-'))
    tempPaths.push(root)
    const repoPath = join(root, 'repo')
    const noGlobalConfig = join(root, 'no-global-gitconfig')
    vi.stubEnv('GIT_CONFIG_GLOBAL', noGlobalConfig)
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
    const env = {
      ...process.env,
      HOME: root,
      GIT_CONFIG_GLOBAL: noGlobalConfig,
      GIT_CONFIG_NOSYSTEM: '1'
    }
    const gitIn = (cwd: string, ...args: string[]): string =>
      execFileSync('git', args, { cwd, encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] })
    const git = (...args: string[]): string => gitIn(repoPath, ...args)
    const runGit = (args: string[]): Promise<{ stdout: string }> =>
      execFileAsync('git', args, { cwd: repoPath, env })

    execFileSync('git', ['init', '--quiet', '-b', 'main', repoPath], { env })
    git('config', 'user.name', 'Orca Test')
    git('config', 'user.email', 'orca@example.test')
    git('config', 'commit.gpgSign', 'false')
    git('config', 'core.hooksPath', '.git/no-hooks')
    git('commit', '--quiet', '--allow-empty', '-m', 'init')

    for (const remote of ['origin', 'upstream', 'parent', 'contributor']) {
      const barePath = join(root, `${remote}.git`)
      execFileSync('git', ['init', '--quiet', '--bare', '-b', 'main', barePath], { env })
      git('remote', 'add', remote, barePath)
      git('push', '--quiet', remote, 'main')
    }
    git('push', '--quiet', 'upstream', 'main:release')
    git('push', '--quiet', 'parent', 'main:develop')
    git('push', '--quiet', 'origin', 'main:feature')
    git('push', '--quiet', 'contributor', 'main:feature')
    git('fetch', '--quiet', '--all')
    git('remote', 'set-head', 'origin', 'main')
    git('remote', 'set-head', 'upstream', 'main')
    git('remote', 'set-head', 'parent', 'develop')
    git('remote', 'set-head', 'contributor', 'main')

    const commit = (message: string): string => {
      git('commit', '--quiet', '--allow-empty', '-m', message)
      return git('rev-parse', 'HEAD').trim()
    }
    const remoteBranchTip = (remote: string, branch: string): string | null => {
      const out = gitIn(
        join(root, `${remote}.git`),
        'for-each-ref',
        '--format=%(objectname)',
        `refs/heads/${branch}`
      ).trim()
      return out || null
    }
    return { repoPath, git, runGit, commit, remoteBranchTip }
  }

  it.each([
    { name: 'Push', forceWithLease: false },
    // --force-with-lease passes when upstream/main is freshly fetched, so the guard must prevent overwriting it.
    { name: 'Force Push', forceWithLease: true }
  ])(
    '$name on a branch cut from upstream/main publishes to origin and leaves upstream/main intact',
    async ({ forceWithLease }) => {
      const { repoPath, git, commit, remoteBranchTip } = createMultiRemoteRepo()
      git('switch', '--quiet', '-c', 'feat', 'upstream/main')
      const featTip = commit('add login')
      let upstreamMainTip = git('rev-parse', 'upstream/main').trim()

      if (forceWithLease) {
        const maintainerTip = git(
          'commit-tree',
          'upstream/main^{tree}',
          '-p',
          'upstream/main',
          '-m',
          'maintainer work'
        ).trim()
        git('push', '--quiet', 'upstream', `${maintainerTip}:refs/heads/main`)
        git('fetch', '--quiet', 'upstream')
        upstreamMainTip = maintainerTip
      }

      await gitPush(repoPath, false, undefined, { forceWithLease })

      expect(remoteBranchTip('upstream', 'main')).toBe(upstreamMainTip)
      expect(remoteBranchTip('upstream', 'feat')).toBeNull()
      expect(remoteBranchTip('origin', 'feat')).toBe(featTip)
    }
  )

  it('companion push on a branch cut from upstream/main publishes to origin instead of upstream', async () => {
    const { repoPath, git, commit, remoteBranchTip } = createMultiRemoteRepo()
    git('switch', '--quiet', '-c', 'feat', 'upstream/main')
    const upstreamMainTip = git('rev-parse', 'upstream/main').trim()
    const featTip = commit('companion change')
    const store: Parameters<typeof pushCompanionMember>[0]['store'] = {
      getWorktreeMetaForHost: () => ({
        displayName: 'wt-1',
        comment: '',
        linkedIssue: null,
        linkedPR: null,
        linkedLinearIssue: null,
        isArchived: false,
        isUnread: false,
        isPinned: false,
        sortOrder: 0,
        lastActivityAt: 0,
        taskFolderMembers: [
          {
            memberId: 'm-1',
            displayName: 'repo',
            kind: 'git',
            sourcePath: repoPath,
            checkoutPath: repoPath,
            relativePath: 'repo'
          }
        ]
      })
    }

    const result = await pushCompanionMember({
      store,
      worktreeId: 'wt-1',
      memberRootPath: repoPath
    })

    expect(result.remote).toBe('origin')
    expect(result.branch).toBe('feat')
    expect(remoteBranchTip('upstream', 'main')).toBe(upstreamMainTip)
    expect(remoteBranchTip('upstream', 'feat')).toBeNull()
    expect(remoteBranchTip('origin', 'feat')).toBe(featTip)
  })

  it.each<{
    name: string
    setup: (git: (...args: string[]) => string) => void
    expectedTarget: { remote: string; refspec: string } | null
  }>([
    {
      name: 'refuses pushing a branch cut from upstream/main into upstream/main',
      setup: (git) => git('switch', '--quiet', '-c', 'feat', 'upstream/main'),
      expectedTarget: null
    },
    {
      name: 'refuses pushing a branch cut from a non-default upstream branch into upstream',
      setup: (git) => git('switch', '--quiet', '-c', 'feat', 'upstream/release'),
      expectedTarget: null
    },
    {
      name: 'refuses pushing a branch cut from a non-upstream remote default branch (HEAD symref)',
      setup: (git) => git('switch', '--quiet', '-c', 'feat', 'parent/develop'),
      expectedTarget: null
    },
    {
      name: 'refuses pushing a branch cut from a non-upstream remote main when its HEAD symref is absent',
      setup: (git) => {
        git('remote', 'set-head', 'parent', '--delete')
        git('switch', '--quiet', '-c', 'feat', 'parent/main')
      },
      expectedTarget: null
    },
    {
      name: 'refuses pushing a branch cut from a non-upstream remote default branch via origin HEAD when its symref is absent',
      setup: (git) => {
        git('push', '--quiet', 'origin', 'main:develop')
        git('fetch', '--quiet', 'origin')
        git('remote', 'set-head', 'origin', 'develop')
        git('remote', 'set-head', 'parent', '--delete')
        git('switch', '--quiet', '-c', 'feat', 'parent/develop')
      },
      expectedTarget: null
    },
    {
      name: 'refuses pushing into parent/main even when parent HEAD points to develop (GitFlow)',
      setup: (git) => git('switch', '--quiet', '-c', 'hotfix', 'parent/main'),
      expectedTarget: null
    },
    {
      name: 'refuses pushing into parent/main when recorded base is on the same remote',
      setup: (git) => {
        git('switch', '--quiet', '-c', 'hotfix', 'parent/main')
        git('config', 'branch.hotfix.base', 'parent/develop')
      },
      expectedTarget: null
    },
    {
      name: 'keeps pushing a non-default fork branch when the fork has no HEAD symref',
      setup: (git) => {
        git('remote', 'set-head', 'contributor', '--delete')
        git('switch', '--quiet', '-c', 'pr-123', 'contributor/feature')
      },
      expectedTarget: { remote: 'contributor', refspec: 'HEAD:feature' }
    },
    {
      name: 'keeps pushing a fork review targeting contributor/main when branch base is origin/main',
      setup: (git) => {
        git('switch', '--quiet', '-c', 'pr-123', 'contributor/main')
        git('config', 'branch.pr-123.base', 'origin/main')
      },
      expectedTarget: { remote: 'contributor', refspec: 'HEAD:main' }
    },
    {
      name: 'keeps pushing when local and upstream branch names match',
      setup: (git) => git('branch', '--quiet', '--set-upstream-to', 'upstream/main'),
      expectedTarget: { remote: 'upstream', refspec: 'HEAD:main' }
    }
  ])('$name', async ({ setup, expectedTarget }) => {
    const { git, runGit } = createMultiRemoteRepo()
    setup(git)
    const branch = git('branch', '--show-current').trim()

    await expect(resolveConfiguredGitPushTarget(runGit)).resolves.toEqual(expectedTarget)
    await expect(hasConfiguredBranchPushTarget(runGit, branch)).resolves.toBe(
      expectedTarget !== null
    )
  })
})
