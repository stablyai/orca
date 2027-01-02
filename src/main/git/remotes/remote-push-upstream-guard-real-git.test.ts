import { execFile, execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveConfiguredBranchPushTarget } from '#shared/git/remotes/git-configured-branch-target'
import {
  resolveConfiguredGitPushTarget,
  type GitPushTargetResolution
} from '#shared/git/remotes/git-push-target-resolution'
import * as gitExecFileModule from '../command-runner/git-exec-file'
import { collectMultiRepoWorkspaceStatus } from '../../runtime/workspaces/source-control/multi-repo-status-aggregator'
import { pushCompanionMember } from '../../runtime/workspaces/task-folder/project-worktree-companion-actions'
import { gitFetch, gitPull, gitPush } from './remote'

const execFileAsync = promisify(execFile)
const PUSH_MODES = [
  { name: 'Push', forceWithLease: false },
  { name: 'Force Push', forceWithLease: true }
]

describe('Push target guard for branches tracking upstream/base remotes (real Git)', () => {
  const tempPaths: string[] = []

  afterEach(() => {
    vi.restoreAllMocks()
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

    execFileSync('git', ['init', '-q', '-b', 'main', repoPath], { env })
    const cfg = (entries: Record<string, string>) => {
      for (const [k, v] of Object.entries(entries)) {
        git('config', k, v)
      }
    }
    cfg({
      'user.name': 'Orca Test',
      'user.email': 'orca@example.test',
      'commit.gpgSign': 'false',
      'core.hooksPath': '.git/no-hooks'
    })
    git('commit', '-q', '--allow-empty', '-m', 'init')

    const createBareRepo = (name: string, defaultBranch: string): string => {
      const barePath = join(root, `${name}.git`)
      execFileSync('git', ['init', '-q', '--bare', '-b', defaultBranch, barePath], { env })
      git('push', '-q', barePath, `main:${defaultBranch}`)
      return barePath
    }
    const heads = { origin: 'main', upstream: 'main', parent: 'develop', contributor: 'main' }
    for (const [remote, head] of Object.entries(heads)) {
      git('remote', 'add', remote, createBareRepo(remote, head))
      if (head !== 'main') {
        git('push', '-q', remote, 'main')
      }
      git('fetch', '-q', remote)
      git('remote', 'set-head', remote, head)
    }
    for (const ref of [
      'upstream main:release',
      'origin main:feature',
      'contributor main:feature'
    ]) {
      git('push', '-q', ...ref.split(' '))
    }
    git('fetch', '-q', '--all')

    const commit = (message: string): string => {
      git('commit', '-q', '--allow-empty', '-m', message)
      return git('rev-parse', 'HEAD').trim()
    }
    const pushDetachedCommit = (remote: string, branch: string, base: string, msg = 'remote') => {
      const tip = git('commit-tree', `${base}^{tree}`, '-p', base, '-m', msg).trim()
      git('push', '-q', remote, `${tip}:refs/heads/${branch}`)
      git('fetch', '-q', remote)
      return tip
    }
    const remoteBranchTip = (remote: string, branch: string): string | null =>
      gitIn(
        join(root, `${remote}.git`),
        'for-each-ref',
        '--format=%(objectname)',
        `refs/heads/${branch}`
      ).trim() || null
    const setRemoteHead = (remote: string, branch: string): void => {
      gitIn(join(root, `${remote}.git`), 'symbolic-ref', 'HEAD', `refs/heads/${branch}`)
    }
    const pushCompanion = async () => {
      const { repositories } = await collectMultiRepoWorkspaceStatus({ workspaceRoot: repoPath })
      return pushCompanionMember({
        expectedStatus: repositories[0]?.statusToken,
        store: {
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
        },
        worktreeId: 'wt-1',
        memberRootPath: repoPath
      })
    }
    return {
      repoPath,
      git,
      cfg,
      runGit,
      commit,
      pushDetachedCommit,
      remoteBranchTip,
      setRemoteHead,
      createBareRepo,
      pushCompanion
    }
  }

  it.each(PUSH_MODES)(
    '$name on a branch cut from upstream/main publishes to origin and leaves upstream/main intact',
    async ({ forceWithLease }) => {
      const { repoPath, git, commit, pushDetachedCommit, remoteBranchTip } = createMultiRemoteRepo()
      git('switch', '--quiet', '-c', 'feat', 'upstream/main')
      const featTip = commit('add login')
      const upstreamMainTip = forceWithLease
        ? pushDetachedCommit('upstream', 'main', 'upstream/main', 'maintainer work')
        : git('rev-parse', 'upstream/main').trim()

      await gitPush(repoPath, false, undefined, { forceWithLease })

      expect(remoteBranchTip('upstream', 'main')).toBe(upstreamMainTip)
      expect(remoteBranchTip('upstream', 'feat')).toBeNull()
      expect(remoteBranchTip('origin', 'feat')).toBe(featTip)
    }
  )

  it.each(
    PUSH_MODES.flatMap((mode) => [
      {
        ...mode,
        label: 'local main tracking upstream/release',
        divergent: ['origin', 'main'] as const,
        targetBranch: 'release',
        config: { 'branch.main.remote': 'upstream', 'branch.main.merge': 'refs/heads/release' }
      },
      {
        ...mode,
        label: 'HEAD shortcut matching recorded base upstream/main',
        divergent: ['upstream', 'main'] as const,
        targetBranch: 'main',
        config: {
          'branch.main.remote': 'origin',
          'branch.main.merge': 'refs/heads/develop',
          'branch.main.pushRemote': 'upstream',
          'branch.main.base': 'refs/remotes/upstream/main'
        }
      }
    ])
  )(
    '$name refuses $label without overwriting protected refs',
    async ({ forceWithLease, divergent, targetBranch, config }) => {
      const { repoPath, cfg, commit, pushDetachedCommit, remoteBranchTip } = createMultiRemoteRepo()
      pushDetachedCommit(divergent[0], divergent[1], `${divergent[0]}/${divergent[1]}`)
      const [originMainTip, upstreamTargetTip] = [
        remoteBranchTip('origin', 'main'),
        remoteBranchTip('upstream', targetBranch)
      ]
      cfg(config)
      commit('local main commit')

      await expect(gitPush(repoPath, false, undefined, { forceWithLease })).rejects.toThrow(
        new RegExp(`Refusing to push 'main' to 'upstream/${targetBranch}'`)
      )
      expect(remoteBranchTip('origin', 'main')).toBe(originMainTip)
      expect(remoteBranchTip('upstream', targetBranch)).toBe(upstreamTargetTip)
    }
  )

  it('pushes and pulls the branch when a tag shares its name', async () => {
    const { repoPath, git, commit, pushDetachedCommit, remoteBranchTip } = createMultiRemoteRepo()
    const tagTip = git('rev-parse', 'main').trim()
    git('push', '--quiet', 'origin', 'main:refs/tags/feature')
    git('switch', '--quiet', '-c', 'feature', 'origin/feature')
    const explicitTarget = { remoteName: 'origin', branchName: 'feature' }

    for (const pushTarget of [undefined, explicitTarget]) {
      const tip = commit('release fix')
      await gitPush(repoPath, false, pushTarget)
      expect(remoteBranchTip('origin', 'feature')).toBe(tip)
    }
    const peerTip = pushDetachedCommit('origin', 'feature', 'HEAD')
    await gitPull(repoPath, explicitTarget)
    expect(git('rev-parse', 'HEAD').trim()).toBe(peerTip)
    expect(git('ls-remote', 'origin', 'refs/tags/feature')).toBe(`${tagTip}\trefs/tags/feature\n`)
  })

  it('keeps the trailing no-break space when checking an existing push destination', async () => {
    const { git, runGit } = createMultiRemoteRepo()
    const branch = 'topic\u00a0'
    git('switch', '-q', '-c', branch, 'origin/feature')
    git('update-ref', 'refs/remotes/origin/topic\u00a0', 'HEAD')

    // An existing origin branch rules out a first publish when tracking a different feature.
    expect((await resolveConfiguredGitPushTarget(runGit)).kind).toBe('rejected')

    git('branch', '--set-upstream-to=origin/topic\u00a0')
    expect(await resolveConfiguredGitPushTarget(runGit)).toEqual({
      kind: 'target',
      remote: 'origin',
      refspec: 'HEAD:refs/heads/topic\u00a0'
    })
  })

  it('does not create a missing remote branch from a detached HEAD', async () => {
    const { repoPath, git, commit, remoteBranchTip } = createMultiRemoteRepo()
    git('switch', '--quiet', '--detach')
    commit('detached work')

    await expect(
      gitPush(repoPath, false, { remoteName: 'origin', branchName: 'missing' })
    ).rejects.toThrow('not a full refname')
    expect(remoteBranchTip('origin', 'missing')).toBeNull()
  })

  it('Fetch in a narrow clone prunes only the deleted branches Orca recorded', async () => {
    const { git, repoPath } = createMultiRemoteRepo()
    git('config', 'remote.origin.fetch', '+refs/heads/main:refs/remotes/origin/main')
    git('push', '-q', 'origin', 'main:refs/pull/7/head')
    git('fetch', '-q', 'origin', 'refs/pull/7/head:refs/remotes/origin/pr/7')
    git('checkout', '-q', '--no-track', '-b', 'topic', 'main')
    await gitPush(repoPath)
    expect(git('for-each-ref', '--format=%(refname)', 'refs/remotes/origin/topic')).not.toBe('')
    git('checkout', '-q', '--no-track', '-b', 'pr/7', 'origin/pr/7')
    git('branch', '-q', '-D', 'topic')
    git('push', '-q', 'origin', ':refs/heads/topic')
    git('update-ref', 'refs/remotes/origin/topic', 'main')

    await gitFetch(repoPath)

    const refs = git('for-each-ref', '--format=%(refname)', 'refs/remotes/origin').split('\n')
    expect(refs).toContain('refs/remotes/origin/pr/7')
    expect(refs).not.toContain('refs/remotes/origin/topic')
  })

  it('refuses a branch tracking upstream/main when origin already has a fetched branch of the same name', async () => {
    const { repoPath, git, commit, pushDetachedCommit, remoteBranchTip } = createMultiRemoteRepo()
    const existingOriginFeature = pushDetachedCommit('origin', 'feature', 'origin/feature')
    git('switch', '--quiet', '-c', 'feature', 'upstream/main')
    commit('local feature commit')

    await expect(gitPush(repoPath, false, undefined, { forceWithLease: true })).rejects.toThrow(
      /Refusing to push 'feature' to 'upstream\/main'/
    )

    expect(remoteBranchTip('origin', 'feature')).toBe(existingOriginFeature)
  })

  it('Force Push keeps a commit that a fetch brought in after the user last looked', async () => {
    const { repoPath, git, commit, pushDetachedCommit, remoteBranchTip } = createMultiRemoteRepo()
    git('switch', '--quiet', '-c', 'feature', 'origin/feature')
    const seenTip = commit('my feature')
    await gitPush(repoPath)
    git('commit', '--quiet', '--amend', '--allow-empty', '-m', 'my rebased feature')
    const teammateTip = pushDetachedCommit('origin', 'feature', 'origin/feature', 'teammate fix')
    const forcePush = (upstreamOid: string) =>
      gitPush(repoPath, false, undefined, {
        forceWithLease: true,
        pushLease: { upstreamName: 'origin/feature', upstreamOid }
      })

    await expect(forcePush(seenTip)).rejects.toThrow(/stale info/)
    expect(remoteBranchTip('origin', 'feature')).toBe(teammateTip)

    await forcePush(teammateTip)
    expect(remoteBranchTip('origin', 'feature')).toBe(git('rev-parse', 'HEAD').trim())
  })

  it('Force Push first-publish fallback fails if origin/<branch> appears and is fetched before git push', async () => {
    const { repoPath, git, commit, pushDetachedCommit, remoteBranchTip } = createMultiRemoteRepo()
    git('switch', '--quiet', '-c', 'feat', 'upstream/main')
    commit('local feat')
    let racedOriginTip: string | null = null
    const originalExec = gitExecFileModule.gitExecFileAsync
    vi.spyOn(gitExecFileModule, 'gitExecFileAsync').mockImplementation((args, opts) => {
      if (args[0] === 'push' && !racedOriginTip) {
        racedOriginTip = pushDetachedCommit('origin', 'feat', 'origin/main', 'concurrent remote')
      }
      return originalExec(args, opts)
    })

    await expect(gitPush(repoPath, false, undefined, { forceWithLease: true })).rejects.toThrow(
      /stale info|rejected/i
    )
    expect(remoteBranchTip('origin', 'feat')).toBe(racedOriginTip)
  })

  type CaseRow = [
    string,
    string,
    GitPushTargetResolution['kind'],
    boolean,
    { remote: string; refspec: string }?
  ]
  it.each<CaseRow>([
    [
      'rejects non-default upstream branch without redirecting to origin',
      'switch -q -c feat upstream/release',
      'rejected',
      false
    ],
    [
      'rejects non-upstream default branch via live HEAD when local symref is absent',
      'remote set-head parent --delete; switch -q -c feat parent/develop',
      'rejected',
      true
    ],
    [
      'rejects non-upstream default branch via live HEAD when local symref is stale',
      'push -q parent main:trunk; fetch -q parent; remote set-head parent trunk; switch -q -c feat parent/develop',
      'rejected',
      true
    ],
    [
      'rejects parent/main even when local symref is absent or recorded base is on parent',
      'remote set-head parent --delete; switch -q -c hotfix parent/main; config branch.hotfix.base parent/develop',
      'rejected',
      false
    ],
    [
      'routes same-name branch matching recorded base on parent to origin first-publish',
      'push -q parent main:release; fetch -q parent; switch -q -c release parent/release; config branch.release.base refs/remotes/parent/release',
      'first-publish',
      false
    ],
    [
      'keeps pushing non-default fork branch when fork has no HEAD symref',
      'remote set-head contributor --delete; switch -q -c pr-123 contributor/feature',
      'target',
      true,
      { remote: 'contributor', refspec: 'HEAD:refs/heads/feature' }
    ],
    [
      'keeps pushing fork review targeting contributor/main when base is origin/main',
      'switch -q -c pr-123 contributor/main; config branch.pr-123.base origin/main',
      'target',
      true,
      { remote: 'contributor', refspec: 'HEAD:refs/heads/main' }
    ],
    [
      'keeps pushing when local and upstream branch names match without matching base',
      'branch -q --set-upstream-to upstream/main',
      'target',
      true,
      { remote: 'upstream', refspec: 'HEAD:refs/heads/main' }
    ],
    [
      'preserves feature branch publication to a separate fork via HEAD shortcut',
      'switch -q -c feat upstream/main; config branch.feat.pushRemote contributor; config branch.feat.base refs/remotes/upstream/main',
      'target',
      false,
      { remote: 'contributor', refspec: 'HEAD' }
    ]
  ])('%s', async (_name, setup, expected, configured, target) => {
    const { git, runGit } = createMultiRemoteRepo()
    for (const command of setup.split('; ')) {
      git(...command.split(' '))
    }
    const branch = git('branch', '--show-current').trim()

    const resolution = await resolveConfiguredGitPushTarget(runGit)
    expect(resolution.kind).toBe(expected)
    if (target) {
      expect(resolution).toEqual({ kind: 'target', ...target })
    }
    expect((await resolveConfiguredBranchPushTarget(runGit, branch)) !== null).toBe(configured)
  })
})
