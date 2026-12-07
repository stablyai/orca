import { execFile, execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { hasConfiguredBranchPushTarget } from '../../../shared/git/remotes/git-configured-branch-target'
import {
  resolveConfiguredGitPushTarget,
  type GitPushTargetResolution
} from '../../../shared/git/remotes/git-push-target-resolution'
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
    gitIn(join(root, 'parent.git'), 'symbolic-ref', 'HEAD', 'refs/heads/develop')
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
    const setRemoteHead = (remote: string, branch: string): void => {
      gitIn(join(root, `${remote}.git`), 'symbolic-ref', 'HEAD', `refs/heads/${branch}`)
    }
    const companionStore = (): Parameters<typeof pushCompanionMember>[0]['store'] => ({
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
    })
    return { repoPath, git, runGit, commit, remoteBranchTip, setRemoteHead, companionStore }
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

  it.each([
    { name: 'Push', forceWithLease: false },
    { name: 'Force Push', forceWithLease: true }
  ])(
    '$name refuses local main tracking upstream/release without redirecting into origin/main',
    async ({ forceWithLease }) => {
      const { repoPath, git, commit, remoteBranchTip } = createMultiRemoteRepo()
      const divergentOriginMain = git(
        'commit-tree',
        'origin/main^{tree}',
        '-p',
        'origin/main',
        '-m',
        'origin main commit'
      ).trim()
      git('push', '--quiet', 'origin', `${divergentOriginMain}:refs/heads/main`)
      git('fetch', '--quiet', 'origin')
      git('branch', '--quiet', '--set-upstream-to', 'upstream/release', 'main')
      const upstreamReleaseTip = remoteBranchTip('upstream', 'release')
      commit('local main commit')

      await expect(gitPush(repoPath, false, undefined, { forceWithLease })).rejects.toThrow(
        /Refusing to push 'main' to 'upstream\/release'/
      )

      expect(remoteBranchTip('origin', 'main')).toBe(divergentOriginMain)
      expect(remoteBranchTip('upstream', 'release')).toBe(upstreamReleaseTip)
    }
  )

  it('pushes a fork branch when local refs/remotes/<remote>/HEAD is stale and never redirects to origin', async () => {
    const { repoPath, git, commit, remoteBranchTip, setRemoteHead } = createMultiRemoteRepo()
    git('push', '--quiet', 'contributor', 'main:develop')
    git('push', '--quiet', 'contributor', 'main:trunk')
    setRemoteHead('contributor', 'trunk')
    git('fetch', '--quiet', 'contributor')
    // Simulate a stale local symref that still names the old default branch.
    git('remote', 'set-head', 'contributor', 'develop')
    git('switch', '--quiet', '-c', 'pr-123', 'contributor/develop')
    const prTip = commit('address fork review')

    await gitPush(repoPath, false)

    expect(remoteBranchTip('contributor', 'develop')).toBe(prTip)
    expect(remoteBranchTip('origin', 'pr-123')).toBeNull()
    expect(git('config', '--get', 'branch.pr-123.remote').trim()).toBe('contributor')
  })

  it('refuses a branch tracking upstream/main when origin already has a fetched branch of the same name', async () => {
    const { repoPath, git, commit, remoteBranchTip } = createMultiRemoteRepo()
    const existingOriginFeature = git(
      'commit-tree',
      'origin/feature^{tree}',
      '-p',
      'origin/feature',
      '-m',
      'existing origin feature'
    ).trim()
    git('push', '--quiet', 'origin', `${existingOriginFeature}:refs/heads/feature`)
    git('fetch', '--quiet', 'origin')
    git('switch', '--quiet', '-c', 'feature', 'upstream/main')
    commit('local feature commit')

    await expect(gitPush(repoPath, false, undefined, { forceWithLease: true })).rejects.toThrow(
      /Refusing to push 'feature' to 'upstream\/main'/
    )

    expect(remoteBranchTip('origin', 'feature')).toBe(existingOriginFeature)
  })

  it('companion push on a branch cut from upstream/main publishes to origin instead of upstream', async () => {
    const { repoPath, git, commit, remoteBranchTip, companionStore } = createMultiRemoteRepo()
    git('switch', '--quiet', '-c', 'feat', 'upstream/main')
    const upstreamMainTip = git('rev-parse', 'upstream/main').trim()
    const featTip = commit('companion change')

    const result = await pushCompanionMember({
      store: companionStore(),
      worktreeId: 'wt-1',
      memberRootPath: repoPath
    })

    expect(result.remote).toBe('origin')
    expect(result.branch).toBe('feat')
    expect(remoteBranchTip('upstream', 'main')).toBe(upstreamMainTip)
    expect(remoteBranchTip('upstream', 'feat')).toBeNull()
    expect(remoteBranchTip('origin', 'feat')).toBe(featTip)
  })

  it('companion push keeps refusing branch.<name>.remote="." even when merge names another branch', async () => {
    const { repoPath, git, commit, remoteBranchTip, companionStore } = createMultiRemoteRepo()
    git('switch', '--quiet', '-c', 'local-feat', '--track', 'main')
    commit('local tracking change')

    await expect(
      pushCompanionMember({
        store: companionStore(),
        worktreeId: 'wt-1',
        memberRootPath: repoPath
      })
    ).rejects.toThrow(/local repository \("\."\)/)

    expect(remoteBranchTip('origin', 'local-feat')).toBeNull()
  })

  it.each<{
    name: string
    setup: (git: (...args: string[]) => string) => void
    expectedKind: GitPushTargetResolution['kind']
    expectedTarget?: { remote: string; refspec: string }
    expectedHasConfiguredTarget: boolean
  }>([
    {
      name: 'routes a new branch cut from upstream/main to first-publish instead of upstream/main',
      setup: (git) => git('switch', '--quiet', '-c', 'feat', 'upstream/main'),
      expectedKind: 'first-publish',
      expectedHasConfiguredTarget: false
    },
    {
      name: 'rejects pushing a branch cut from a non-default upstream branch without redirecting to origin',
      setup: (git) => git('switch', '--quiet', '-c', 'feat', 'upstream/release'),
      expectedKind: 'rejected',
      expectedHasConfiguredTarget: false
    },
    {
      name: 'rejects pushing a branch cut from a non-upstream remote default branch (live HEAD verified)',
      setup: (git) => git('switch', '--quiet', '-c', 'feat', 'parent/develop'),
      expectedKind: 'rejected',
      expectedHasConfiguredTarget: false
    },
    {
      name: 'rejects pushing a branch cut from a non-upstream remote main when its HEAD symref is absent',
      setup: (git) => {
        git('remote', 'set-head', 'parent', '--delete')
        git('switch', '--quiet', '-c', 'feat', 'parent/main')
      },
      expectedKind: 'rejected',
      expectedHasConfiguredTarget: false
    },
    {
      name: 'rejects pushing a branch cut from a non-upstream remote default branch via origin HEAD when its symref is absent',
      setup: (git) => {
        git('push', '--quiet', 'origin', 'main:develop')
        git('fetch', '--quiet', 'origin')
        git('remote', 'set-head', 'origin', 'develop')
        git('remote', 'set-head', 'parent', '--delete')
        git('switch', '--quiet', '-c', 'feat', 'parent/develop')
      },
      expectedKind: 'rejected',
      expectedHasConfiguredTarget: false
    },
    {
      name: 'rejects pushing into parent/main even when parent HEAD points to develop (GitFlow)',
      setup: (git) => git('switch', '--quiet', '-c', 'hotfix', 'parent/main'),
      expectedKind: 'rejected',
      expectedHasConfiguredTarget: false
    },
    {
      name: 'rejects pushing into parent/main when recorded base is on the same remote',
      setup: (git) => {
        git('switch', '--quiet', '-c', 'hotfix', 'parent/main')
        git('config', 'branch.hotfix.base', 'parent/develop')
      },
      expectedKind: 'rejected',
      expectedHasConfiguredTarget: false
    },
    {
      name: 'keeps pushing a non-default fork branch when the fork has no HEAD symref',
      setup: (git) => {
        git('remote', 'set-head', 'contributor', '--delete')
        git('switch', '--quiet', '-c', 'pr-123', 'contributor/feature')
      },
      expectedKind: 'target',
      expectedTarget: { remote: 'contributor', refspec: 'HEAD:feature' },
      expectedHasConfiguredTarget: true
    },
    {
      name: 'keeps pushing a fork review targeting contributor/main when branch base is origin/main',
      setup: (git) => {
        git('switch', '--quiet', '-c', 'pr-123', 'contributor/main')
        git('config', 'branch.pr-123.base', 'origin/main')
      },
      expectedKind: 'target',
      expectedTarget: { remote: 'contributor', refspec: 'HEAD:main' },
      expectedHasConfiguredTarget: true
    },
    {
      name: 'keeps pushing when local and upstream branch names match',
      setup: (git) => git('branch', '--quiet', '--set-upstream-to', 'upstream/main'),
      expectedKind: 'target',
      expectedTarget: { remote: 'upstream', refspec: 'HEAD:main' },
      expectedHasConfiguredTarget: true
    }
  ])('$name', async ({ setup, expectedKind, expectedTarget, expectedHasConfiguredTarget }) => {
    const { git, runGit } = createMultiRemoteRepo()
    setup(git)
    const branch = git('branch', '--show-current').trim()

    const resolution = await resolveConfiguredGitPushTarget(runGit)
    expect(resolution.kind).toBe(expectedKind)
    if (expectedTarget) {
      expect(resolution).toEqual({ kind: 'target', ...expectedTarget })
    }
    await expect(hasConfiguredBranchPushTarget(runGit, branch)).resolves.toBe(
      expectedHasConfiguredTarget
    )
  })
})
