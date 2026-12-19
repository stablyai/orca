import { execFile, execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  GitTrackingRefReadError,
  hasConfiguredBranchPushTarget
} from '../../../shared/git/remotes/git-configured-branch-target'
import {
  resolveConfiguredGitPushTarget,
  type GitPushTargetResolution
} from '../../../shared/git/remotes/git-push-target-resolution'
import * as gitExecFileModule from '../command-runner/git-exec-file'
import { _resetSshHostnameResolutionCache } from '../../github/repositories/github-ssh-host-alias-resolution'
import { collectMultiRepoWorkspaceStatus } from '../../runtime/workspaces/source-control/multi-repo-status-aggregator'
import { pushCompanionMember } from '../../runtime/workspaces/task-folder/project-worktree-companion-actions'
import { gitPush } from './remote'

const execFileAsync = promisify(execFile)
const PUSH_MODES = [
  { name: 'Push', forceWithLease: false },
  { name: 'Force Push', forceWithLease: true }
]

describe('Push target guard for branches tracking upstream/base remotes (real Git)', () => {
  const tempPaths: string[] = []

  afterEach(() => {
    _resetSshHostnameResolutionCache()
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

  it.each(PUSH_MODES)(
    '$name checks remote.<name>.pushurl HEAD when it differs from fetch url',
    async ({ forceWithLease }) => {
      const { repoPath, git, commit, createBareRepo, remoteBranchTip, setRemoteHead } =
        createMultiRemoteRepo()
      const pushBarePath = createBareRepo('parent-push', 'develop')
      git('push', '--quiet', 'parent', 'main:trunk')
      setRemoteHead('parent', 'trunk')
      git('remote', 'set-url', '--push', 'parent', pushBarePath)
      git('switch', '--quiet', '-c', 'feat', 'parent/develop')
      const pushDevelopTip = remoteBranchTip('parent-push', 'develop')
      commit('do not overwrite pushurl default')

      await expect(gitPush(repoPath, false, undefined, { forceWithLease })).rejects.toThrow(
        /Refusing to push 'feat' to 'parent\/develop'/
      )
      expect(remoteBranchTip('parent-push', 'develop')).toBe(pushDevelopTip)
    }
  )

  const forkTarget = {
    remoteName: 'contributor',
    branchName: 'feature',
    remoteUrl: 'https://github.com/alice/demo.git'
  }

  it.each(['pushurl', 'pushInsteadOf'])(
    'refuses an explicit fork push redirected by %s',
    async (redirect) => {
      const { repoPath, git, commit, remoteBranchTip } = createMultiRemoteRepo()
      vi.stubEnv('GIT_ALLOW_PROTOCOL', 'file')
      const otherUrl = git('remote', 'get-url', 'origin').trim()
      git('remote', 'set-url', 'contributor', forkTarget.remoteUrl)
      if (redirect === 'pushurl') {
        git('remote', 'set-url', '--push', 'contributor', otherUrl)
      } else {
        git('config', `url.${otherUrl}.pushInsteadOf`, forkTarget.remoteUrl)
      }
      const before = remoteBranchTip('origin', 'feature')
      commit('fork change')

      await expect(gitPush(repoPath, false, forkTarget)).rejects.toThrow(
        'Push URL does not match the PR fork'
      )
      expect(remoteBranchTip('origin', 'feature')).toBe(before)
    }
  )

  async function createSshFork(pushUrl: string, target = forkTarget) {
    const repo = createMultiRemoteRepo()
    vi.stubEnv('HOME', repo.repoPath)
    vi.stubEnv('USERPROFILE', repo.repoPath)
    await mkdir(join(repo.repoPath, '.ssh'))
    await writeFile(
      join(repo.repoPath, '.ssh', 'config'),
      'Host github-work\n  HostName github.com\nHost ghe-work\n  HostName ghe.example\n'
    )
    // Let ssh -G resolve the actual config, but keep the Git transport entirely local.
    vi.stubEnv('GIT_ALLOW_PROTOCOL', 'file:ssh')
    vi.stubEnv('GIT_SSH_VARIANT', 'ssh')
    vi.stubEnv('GIT_SSH_COMMAND', "sh -c 'exec git receive-pack ../contributor.git'")
    repo.git('remote', 'set-url', 'contributor', target.remoteUrl)
    repo.git('remote', 'set-url', '--push', 'contributor', pushUrl)
    return repo
  }

  it('refuses an explicit fork push before updating any of multiple push URLs', async () => {
    const { repoPath, git, commit, remoteBranchTip } = await createSshFork(
      'git@github.com:alice/demo.git'
    )
    const otherUrl = git('remote', 'get-url', 'origin').trim()
    git('remote', 'set-url', '--add', '--push', 'contributor', otherUrl)
    const before = remoteBranchTip('contributor', 'feature')
    commit('fork change')

    await expect(gitPush(repoPath, false, forkTarget)).rejects.toThrow(
      'Push URL does not match the PR fork'
    )
    expect(remoteBranchTip('contributor', 'feature')).toBe(before)
    expect(remoteBranchTip('origin', 'feature')).toBe(before)
  })

  it.each([
    ['git@github-work:alice/demo.git', 'github.com'],
    ['ssh://git@ghe-work/alice/demo.git', 'ghe.example']
  ])('allows an explicit fork push through %s resolving to %s', async (url, host) => {
    const target = { ...forkTarget, remoteUrl: `https://${host}/alice/demo.git` }
    const { repoPath, commit, remoteBranchTip } = await createSshFork(url, target)
    const tip = commit('fork change')

    await gitPush(repoPath, false, target)
    expect(remoteBranchTip('contributor', 'feature')).toBe(tip)
  })

  it.each([
    'git@github-work:bob/demo.git',
    'git@github-work:alice/other.git',
    'git@ghe-work:alice/demo.git'
  ])('refuses an explicit fork push to a different repository at %s', async (url) => {
    const { repoPath, commit, remoteBranchTip } = await createSshFork(url)
    const before = remoteBranchTip('contributor', 'feature')
    commit('fork change')

    await expect(gitPush(repoPath, false, forkTarget)).rejects.toThrow(
      'Push URL does not match the PR fork'
    )
    expect(remoteBranchTip('contributor', 'feature')).toBe(before)
  })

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
    const { repoPath, git, commit, pushDetachedCommit, remoteBranchTip } = createMultiRemoteRepo()
    const existingOriginFeature = pushDetachedCommit('origin', 'feature', 'origin/feature')
    git('switch', '--quiet', '-c', 'feature', 'upstream/main')
    commit('local feature commit')

    await expect(gitPush(repoPath, false, undefined, { forceWithLease: true })).rejects.toThrow(
      /Refusing to push 'feature' to 'upstream\/main'/
    )

    expect(remoteBranchTip('origin', 'feature')).toBe(existingOriginFeature)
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

  it('propagates tracking-ref read errors instead of falling back to first-publish', async () => {
    const { git, runGit } = createMultiRemoteRepo()
    git('switch', '--quiet', '-c', 'feat', 'upstream/main')

    await expect(
      resolveConfiguredGitPushTarget((args) =>
        args[0] === 'for-each-ref' ? Promise.reject(new Error('transient io error')) : runGit(args)
      )
    ).rejects.toBeInstanceOf(GitTrackingRefReadError)
  })

  it.each<[string, string[]?]>([
    ['no pushRemote'],
    ['branch.<name>.pushRemote=upstream', ['config', 'branch.feat.pushRemote', 'upstream']],
    ['remote.pushDefault=upstream', ['config', 'remote.pushDefault', 'upstream']]
  ])(
    'companion push on upstream/main (%s) publishes to origin like Source Control',
    async (_label, extraConfig) => {
      const { git, commit, remoteBranchTip, pushCompanion } = createMultiRemoteRepo()
      git('switch', '-q', '-c', 'feat', 'upstream/main')
      if (extraConfig) {
        git(...extraConfig)
      }
      const upstreamMainTip = git('rev-parse', 'upstream/main').trim()
      const featTip = commit('companion change')
      const result = await pushCompanion()
      expect(result).toMatchObject({ remote: 'origin', branch: 'feat' })
      expect(remoteBranchTip('upstream', 'main')).toBe(upstreamMainTip)
      expect(remoteBranchTip('upstream', 'feat')).toBeNull()
      expect(remoteBranchTip('origin', 'feat')).toBe(featTip)
      expect(git('config', '--get', 'branch.feat.remote').trim()).toBe('origin')
      expect(git('config', '--get', 'branch.feat.merge').trim()).toBe('refs/heads/feat')
      if (!extraConfig) {
        const nextTip = commit('second companion change')
        await expect(pushCompanion()).resolves.toMatchObject({ remote: 'origin', branch: 'feat' })
        expect(remoteBranchTip('origin', 'feat')).toBe(nextTip)
        expect(remoteBranchTip('upstream', 'main')).toBe(upstreamMainTip)
      }
    }
  )

  it('companion push honors explicit pushRemote outside refs/heads/, keeps fork targets, and refuses "."', async () => {
    const { git, cfg, commit, remoteBranchTip, pushCompanion } = createMultiRemoteRepo()
    git('switch', '-q', '-c', 'review-feat')
    cfg({
      'branch.review-feat.pushRemote': 'contributor',
      'branch.review-feat.merge': 'refs/review/review-feat'
    })
    const reviewTip = commit('review change')
    await expect(pushCompanion()).resolves.toMatchObject({
      remote: 'contributor',
      branch: 'review-feat'
    })
    expect(remoteBranchTip('contributor', 'review-feat')).toBe(reviewTip)
    expect(remoteBranchTip('origin', 'review-feat')).toBeNull()

    git('switch', '-q', '-c', 'fork-pr', 'contributor/feature')
    const forkTip = commit('fork change')
    await expect(pushCompanion()).resolves.toMatchObject({
      remote: 'contributor',
      branch: 'feature'
    })
    expect(remoteBranchTip('contributor', 'feature')).toBe(forkTip)
    expect(git('config', '--get', 'branch.fork-pr.merge').trim()).toBe('refs/heads/feature')

    git('switch', '-q', '-c', 'local-feat', '--track', 'main')
    commit('local tracking change')
    await expect(pushCompanion()).rejects.toThrow(/local repository \("\."\)/)
    expect(remoteBranchTip('origin', 'local-feat')).toBeNull()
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
      { remote: 'contributor', refspec: 'HEAD:feature' }
    ],
    [
      'keeps pushing fork review targeting contributor/main when base is origin/main',
      'switch -q -c pr-123 contributor/main; config branch.pr-123.base origin/main',
      'target',
      true,
      { remote: 'contributor', refspec: 'HEAD:main' }
    ],
    [
      'keeps pushing when local and upstream branch names match without matching base',
      'branch -q --set-upstream-to upstream/main',
      'target',
      true,
      { remote: 'upstream', refspec: 'HEAD:main' }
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
    await expect(hasConfiguredBranchPushTarget(runGit, branch)).resolves.toBe(configured)
  })
})
