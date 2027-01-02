import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { belongsToAnotherBranch } from '#shared/worktree/hosted-review/hosted-review-branch-ownership'
import type { GitPushTarget } from '#shared/worktree/types'
import { clearEffectiveUpstreamStatusCaches } from '../../../git/source-control/upstream/effective-upstream-status-cache'
import { invalidateGitUpstreamStatusReads } from '../../../git/source-control/upstream/upstream'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { RpcDispatcher } from '../../rpc/dispatcher'
import { GIT_METHODS } from '../../rpc/methods/source-control/git/git'
import { noClientBrowserPages } from '../../rpc/testing/no-client-browser-pages.test-fixtures'
import type { RuntimeGitCommandHost, RuntimeGitTarget } from './runtime-git-command-target'
import { RuntimeGitStatusCommands } from './runtime-git-status-commands'
import { RuntimeGitSyncCommands } from './runtime-git-sync-commands'

const FORK_REMOTE_URL = 'https://github.com/contributor/repo.git'
const FORK_PUSH_TARGET: GitPushTarget = {
  remoteName: 'contributor-repo',
  branchName: 'fix-typo',
  remoteUrl: FORK_REMOTE_URL
}

describe('RuntimeGitSyncCommands default pushTarget (real Git)', () => {
  const roots: string[] = []
  afterEach(() => {
    vi.unstubAllEnvs()
    clearEffectiveUpstreamStatusCaches()
    invalidateGitUpstreamStatusReads()
    for (const root of roots.splice(0)) {
      rmSync(root, { recursive: true, force: true })
    }
  })

  function setupForkPrWorktree() {
    const root = mkdtempSync(join(tmpdir(), 'orca-runtime-fork-sync-'))
    roots.push(root)
    const envVars: Record<string, string> = {
      GIT_CONFIG_GLOBAL: join(root, 'no-global'),
      GIT_CONFIG_NOSYSTEM: '1',
      HOME: root,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com'
    }
    for (const [k, v] of Object.entries(envVars)) {
      vi.stubEnv(k, v)
    }
    const git = (cwd: string, ...args: string[]) =>
      execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    const commit = (cwd: string, msg: string) =>
      git(cwd, '-c', 'commit.gpgSign=false', 'commit', '-q', '--allow-empty', '-m', msg)
    const [origin, fork, contributor, repo, wt] = [
      'origin.git',
      'fork.git',
      'contributor',
      'repo',
      'wt'
    ].map((n) => join(root, n))
    git(root, 'init', '-q', '--bare', '-b', 'main', origin)
    git(root, 'init', '-q', '--bare', '-b', 'main', fork)
    git(root, 'init', '-q', '-b', 'main', contributor)
    commit(contributor, 'init')
    git(contributor, 'push', '-q', origin, 'main')
    git(contributor, 'checkout', '-q', '-b', 'fix-typo')
    commit(contributor, 'pr commit')
    git(contributor, 'push', '-q', fork, 'main', 'fix-typo')
    const prHeadSha = git(contributor, 'rev-parse', 'HEAD').trim()
    git(contributor, 'push', '-q', origin, 'fix-typo:refs/pull/7/head')
    git(root, 'clone', '-q', origin, repo)
    git(repo, 'fetch', '-q', 'origin', 'refs/pull/7/head')
    git(repo, 'config', `url.${pathToFileURL(fork).href}.insteadOf`, FORK_REMOTE_URL)
    git(repo, 'worktree', 'add', '-q', '--no-track', '-b', 'fix-typo', wt, prHeadSha)

    let currentPushTarget: GitPushTarget | undefined = FORK_PUSH_TARGET
    const sel = `repo-1::${wt}`
    const host: RuntimeGitCommandHost = {
      resolveRuntimeGitTarget: async (): Promise<RuntimeGitTarget> => {
        const g = {
          path: wt,
          head: git(wt, 'rev-parse', 'HEAD').trim(),
          branch: '',
          isBare: false,
          isMainWorktree: false
        }
        return {
          worktree: {
            ...g,
            git: g,
            id: sel,
            repoId: 'repo-1',
            displayName: 'fix-typo',
            comment: '',
            linkedIssue: null,
            linkedPR: 7,
            linkedLinearIssue: null,
            isArchived: false,
            isUnread: false,
            isPinned: false,
            sortOrder: 0,
            lastActivityAt: 0,
            ...(currentPushTarget ? { pushTarget: currentPushTarget } : {})
          },
          repo: {
            id: 'repo-1',
            path: repo,
            displayName: 'repo',
            badgeColor: '',
            addedAt: 0,
            kind: 'git'
          },
          executionHostId: 'local'
        }
      },
      getRuntimeSettings: () => ({}),
      persistMaterializedPushTarget: (_w, next) => {
        currentPushTarget = next
      }
    }
    return {
      sync: new RuntimeGitSyncCommands(host),
      status: new RuntimeGitStatusCommands(host),
      sel,
      wt,
      contributor,
      origin,
      fork,
      prHeadSha,
      git,
      commit
    }
  }

  it('defaults untargeted status, push, upstreamStatus, fetch, fastForward, and pull to the fork PR branch', async () => {
    const s = setupForkPrWorktree()
    const unmat = {
      hasUpstream: false,
      upstreamName: 'contributor-repo/fix-typo',
      hasConfiguredPushTarget: true
    }
    expect((await s.status.getRuntimeGitStatus(s.sel)).upstreamStatus).toMatchObject(unmat)
    expect(await s.sync.getRuntimeGitUpstreamStatus(s.sel)).toMatchObject(unmat)
    s.commit(s.wt, 'phone follow-up')
    const phoneCommit = s.git(s.wt, 'rev-parse', 'HEAD').trim()
    await s.sync.pushRuntimeGit(s.sel, true)
    expect(s.git(s.fork, 'rev-parse', 'refs/heads/fix-typo').trim()).toBe(phoneCommit)
    expect(s.git(s.origin, 'for-each-ref', '--format=%(refname)')).not.toContain(
      'refs/heads/fix-typo'
    )
    s.git(s.contributor, 'pull', '-q', s.fork, 'fix-typo')
    s.commit(s.contributor, 'contributor update 1')
    const update1 = s.git(s.contributor, 'rev-parse', 'HEAD').trim()
    s.git(s.contributor, 'push', '-q', s.fork, 'fix-typo')
    await s.sync.fetchRuntimeGit(s.sel)
    const behind = {
      hasUpstream: true,
      upstreamName: 'contributor-repo/fix-typo',
      ahead: 0,
      behind: 1
    }
    expect((await s.status.getRuntimeGitStatus(s.sel)).upstreamStatus).toMatchObject(behind)
    expect(await s.sync.getRuntimeGitUpstreamStatus(s.sel)).toMatchObject(behind)
    await s.sync.fastForwardRuntimeGit(s.sel)
    expect(s.git(s.wt, 'rev-parse', 'HEAD').trim()).toBe(update1)
    s.commit(s.contributor, 'contributor update 2')
    const update2 = s.git(s.contributor, 'rev-parse', 'HEAD').trim()
    s.git(s.contributor, 'push', '-q', s.fork, 'fix-typo')
    await s.sync.pullRuntimeGit(s.sel)
    expect(s.git(s.wt, 'rev-parse', 'HEAD').trim()).toBe(update2)
    expect(s.git(s.origin, 'for-each-ref', '--format=%(refname)')).not.toContain(
      'refs/heads/fix-typo'
    )
    s.git(s.wt, 'update-ref', '-d', 'refs/remotes/contributor-repo/fix-typo')
    invalidateGitUpstreamStatusReads()
    expect((await s.status.getRuntimeGitStatus(s.sel)).upstreamStatus).toMatchObject(unmat)
  })

  it('does not apply a stale stored pushTarget after an external branch switch or detached HEAD', async () => {
    const s = setupForkPrWorktree()
    const noUp = { hasUpstream: false, ahead: 0, behind: 0 }
    s.git(s.wt, 'checkout', '-q', '--no-track', '-b', 'spike/fix-typo', 'origin/main')
    s.commit(s.wt, 'unrelated spike')
    expect((await s.status.getRuntimeGitStatus(s.sel)).upstreamStatus).toEqual(noUp)
    await s.sync.fetchRuntimeGit(s.sel)
    expect(() => s.git(s.wt, 'config', '--get', 'branch.spike/fix-typo.remote')).toThrow()
    await s.sync.pushRuntimeGit(s.sel, false, undefined, true)
    expect(s.git(s.fork, 'rev-parse', 'refs/heads/fix-typo').trim()).toBe(s.prHeadSha)
    s.git(s.wt, 'checkout', '-q', '-b', 'release', '--track', 'origin/main')
    expect(await s.sync.getRuntimeGitUpstreamStatus(s.sel)).toMatchObject({
      hasUpstream: true,
      upstreamName: 'origin/main'
    })
    await s.sync.pullRuntimeGit(s.sel)
    expect(s.git(s.wt, 'config', '--get', 'branch.release.remote').trim()).toBe('origin')
    expect(s.git(s.wt, 'config', '--get', 'branch.release.merge').trim()).toBe('refs/heads/main')
    s.git(s.wt, 'checkout', '-q', '--detach', 'fix-typo')
    s.commit(s.wt, 'detached commit')
    expect((await s.status.getRuntimeGitStatus(s.sel)).upstreamStatus).toEqual(noUp)
    expect(await s.sync.getRuntimeGitUpstreamStatus(s.sel)).toEqual(noUp)
    await expect(s.sync.pushRuntimeGit(s.sel)).rejects.toThrow()
    expect(s.git(s.fork, 'rev-parse', 'refs/heads/fix-typo').trim()).toBe(s.prHeadSha)
  })

  it('never reads the checked-out branch for a window that gave up before Git started', async () => {
    const s = setupForkPrWorktree()
    const stop = new AbortController()
    let givesUp = false
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the dispatcher reads the runtime ID and git.history one method.
    const runtime = {
      parts: { host: { getRuntimeId: () => 'runtime-test' }, browser: noClientBrowserPages },
      getRuntimeGitHistory: (...args: Parameters<typeof s.status.getRuntimeGitHistory>) => {
        const reading = s.status.getRuntimeGitHistory(...args)
        if (givesUp) {
          stop.abort()
        }
        return reading
      }
    } as unknown as OrcaRuntimeService
    const dispatcher = new RpcDispatcher({ runtime, methods: GIT_METHODS })
    const params = { worktree: s.sel, limit: 1, currentRefOnly: true }
    const read = () =>
      dispatcher.dispatch(
        { id: '1', authToken: 'test', method: 'git.history', params },
        { signal: stop.signal }
      )
    const currentRef = { id: 'refs/heads/fix-typo', revision: s.prHeadSha }
    expect(await read()).toMatchObject({ ok: true, result: { currentRef, items: [] } })
    givesUp = true
    expect(await read()).toMatchObject({ ok: false })
  })

  it('refuses an explicit pushTarget saved for a branch that is no longer checked out', async () => {
    const s = setupForkPrWorktree()
    const saved = { ...FORK_PUSH_TARGET, localBranchName: 'fix-typo' }
    s.git(s.wt, 'checkout', '-q', '-b', 'followup')
    s.commit(s.wt, 'follow-up work')
    const followup = s.git(s.wt, 'rev-parse', 'HEAD').trim()
    await expect(s.sync.pullRuntimeGit(s.sel, saved)).rejects.toThrow()
    await expect(s.sync.fastForwardRuntimeGit(s.sel, saved)).rejects.toThrow()
    await expect(s.sync.pushRuntimeGit(s.sel, false, saved)).rejects.toThrow()
    expect(s.git(s.fork, 'rev-parse', 'refs/heads/fix-typo').trim()).toBe(s.prHeadSha)

    s.git(s.wt, 'checkout', '-q', 'fix-typo')
    s.git(s.wt, 'merge', '-q', '--ff-only', 'followup')
    await s.sync.pushRuntimeGit(s.sel, false, saved)
    expect(s.git(s.fork, 'rev-parse', 'refs/heads/fix-typo').trim()).toBe(followup)
  })

  // macOS Git composes both spellings to one branch.
  it.skipIf(process.platform === 'darwin').each([
    ['caf\u00e9', 'cafe\u0301'],
    ['cafe\u0301', 'caf\u00e9']
  ])('keeps a look-alike branch out of the PR saved for %j', async (own, lookAlike) => {
    const s = setupForkPrWorktree()
    s.git(s.wt, 'checkout', '-q', '-b', own)
    const saved = { ...FORK_PUSH_TARGET, localBranchName: own }
    await s.sync.pushRuntimeGit(s.sel, false, saved)
    s.git(s.wt, 'checkout', '-q', '-b', lookAlike)
    s.commit(s.wt, 'other work')
    await expect(s.sync.pullRuntimeGit(s.sel, saved)).rejects.toThrow('belongs to')
    await expect(s.sync.pushRuntimeGit(s.sel, false, saved)).rejects.toThrow('belongs to')
    expect(s.git(s.fork, 'rev-parse', 'refs/heads/fix-typo').trim()).toBe(s.prHeadSha)
    for (const review of [
      { linkedPR: 7, pushTarget: saved },
      { linkedPR: 7, reviewLinkBranch: own }
    ]) {
      expect(belongsToAnotherBranch(review, lookAlike)).toBe(true)
    }
  })
})
