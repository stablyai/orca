import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GitPushTarget } from '../../../../shared/worktree/types'
import { clearEffectiveUpstreamStatusCaches } from '../../../git/source-control/upstream/effective-upstream-status-cache'
import { invalidateGitUpstreamStatusReads } from '../../../git/source-control/upstream/upstream'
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

  function setupForkPrWorktree(initialPushTarget: GitPushTarget) {
    const root = mkdtempSync(join(tmpdir(), 'orca-runtime-fork-sync-'))
    roots.push(root)
    const noGlobal = join(root, 'no-global')
    vi.stubEnv('GIT_CONFIG_GLOBAL', noGlobal)
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
    vi.stubEnv('HOME', root)
    const env = {
      ...process.env,
      HOME: root,
      GIT_CONFIG_GLOBAL: noGlobal,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com'
    }
    const git = (cwd: string, ...args: string[]) =>
      execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    const commit = (cwd: string, msg: string) =>
      git(cwd, '-c', 'commit.gpgSign=false', 'commit', '-q', '--allow-empty', '-m', msg)
    const [origin, fork, contributor, repo, worktreePath] = [
      'origin.git',
      'fork.git',
      'contributor',
      'repo',
      'wt'
    ].map((name) => join(root, name))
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
    git(repo, 'worktree', 'add', '-q', '--no-track', '-b', 'fix-typo', worktreePath, prHeadSha)

    let currentPushTarget: GitPushTarget | undefined = initialPushTarget
    const host: RuntimeGitCommandHost = {
      resolveRuntimeGitTarget: async (): Promise<RuntimeGitTarget> => {
        const g = {
          path: worktreePath,
          head: git(worktreePath, 'rev-parse', 'HEAD').trim(),
          branch: '',
          isBare: false,
          isMainWorktree: false
        }
        return {
          worktree: {
            ...g,
            git: g,
            id: `repo-1::${worktreePath}`,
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
      commands: new RuntimeGitSyncCommands(host),
      statusCommands: new RuntimeGitStatusCommands(host),
      selector: `id:repo-1::${worktreePath}`,
      worktreePath,
      contributor,
      origin,
      fork,
      prHeadSha,
      git,
      commit,
      refs: (bare: string) => git(root, '--git-dir', bare, 'for-each-ref', '--format=%(refname)'),
      headOf: (cwd: string) => git(cwd, 'rev-parse', 'HEAD').trim()
    }
  }

  it('defaults untargeted status, push, upstreamStatus, fetch, fastForward, and pull to the fork PR branch', async () => {
    const s = setupForkPrWorktree(FORK_PUSH_TARGET)
    const unmaterialized = {
      hasUpstream: false,
      upstreamName: 'contributor-repo/fix-typo',
      hasConfiguredPushTarget: true
    }
    expect((await s.statusCommands.getRuntimeGitStatus(s.selector)).upstreamStatus).toMatchObject(
      unmaterialized
    )
    expect(await s.commands.getRuntimeGitUpstreamStatus(s.selector)).toMatchObject(unmaterialized)
    s.commit(s.worktreePath, 'phone follow-up')
    const phoneCommit = s.headOf(s.worktreePath)
    await s.commands.pushRuntimeGit(s.selector, true)
    expect(s.git(s.fork, 'rev-parse', 'refs/heads/fix-typo').trim()).toBe(phoneCommit)
    expect(s.refs(s.origin)).not.toContain('refs/heads/fix-typo')
    s.git(s.contributor, 'pull', '-q', s.fork, 'fix-typo')
    s.commit(s.contributor, 'contributor update 1')
    const update1 = s.headOf(s.contributor)
    s.git(s.contributor, 'push', '-q', s.fork, 'fix-typo')
    await s.commands.fetchRuntimeGit(s.selector)
    const behindOne = {
      hasUpstream: true,
      upstreamName: 'contributor-repo/fix-typo',
      ahead: 0,
      behind: 1
    }
    expect((await s.statusCommands.getRuntimeGitStatus(s.selector)).upstreamStatus).toMatchObject(
      behindOne
    )
    expect(await s.commands.getRuntimeGitUpstreamStatus(s.selector)).toMatchObject(behindOne)
    await s.commands.fastForwardRuntimeGit(s.selector)
    expect(s.headOf(s.worktreePath)).toBe(update1)
    s.commit(s.contributor, 'contributor update 2')
    const update2 = s.headOf(s.contributor)
    s.git(s.contributor, 'push', '-q', s.fork, 'fix-typo')
    await s.commands.pullRuntimeGit(s.selector)
    expect(s.headOf(s.worktreePath)).toBe(update2)
    expect(s.refs(s.origin)).not.toContain('refs/heads/fix-typo')
    // Pruned remote-tracking ref with configured tracking must report hasUpstream: false, not 0/0.
    s.git(s.worktreePath, 'update-ref', '-d', 'refs/remotes/contributor-repo/fix-typo')
    invalidateGitUpstreamStatusReads()
    expect((await s.statusCommands.getRuntimeGitStatus(s.selector)).upstreamStatus).toMatchObject(
      unmaterialized
    )
  })

  it('does not apply a stale stored pushTarget after an external branch switch or detached HEAD', async () => {
    const s = setupForkPrWorktree(FORK_PUSH_TARGET)
    const noUpstream = { hasUpstream: false, ahead: 0, behind: 0 }
    // Untracked lookalike branch must not inherit an unstamped legacy fork target.
    s.git(s.worktreePath, 'checkout', '-q', '--no-track', '-b', 'spike/fix-typo', 'origin/main')
    s.commit(s.worktreePath, 'unrelated spike')
    expect((await s.statusCommands.getRuntimeGitStatus(s.selector)).upstreamStatus).toEqual(
      noUpstream
    )
    await s.commands.fetchRuntimeGit(s.selector)
    expect(() => s.git(s.worktreePath, 'config', '--get', 'branch.spike/fix-typo.remote')).toThrow()
    await s.commands.pushRuntimeGit(s.selector, false, undefined, true)
    expect(s.git(s.fork, 'rev-parse', 'refs/heads/fix-typo').trim()).toBe(s.prHeadSha)
    // Branch tracking origin/main must keep its own upstream.
    s.git(s.worktreePath, 'checkout', '-q', '-b', 'release', '--track', 'origin/main')
    expect(await s.commands.getRuntimeGitUpstreamStatus(s.selector)).toMatchObject({
      hasUpstream: true,
      upstreamName: 'origin/main'
    })
    await s.commands.pullRuntimeGit(s.selector)
    expect(s.git(s.worktreePath, 'config', '--get', 'branch.release.remote').trim()).toBe('origin')
    expect(s.git(s.worktreePath, 'config', '--get', 'branch.release.merge').trim()).toBe(
      'refs/heads/main'
    )
    // Detached HEAD must not inherit the stored pushTarget.
    s.git(s.worktreePath, 'checkout', '-q', '--detach', 'fix-typo')
    s.commit(s.worktreePath, 'detached commit')
    expect((await s.statusCommands.getRuntimeGitStatus(s.selector)).upstreamStatus).toEqual(
      noUpstream
    )
    expect(await s.commands.getRuntimeGitUpstreamStatus(s.selector)).toEqual(noUpstream)
    await expect(s.commands.pushRuntimeGit(s.selector)).rejects.toThrow()
    expect(s.git(s.fork, 'rev-parse', 'refs/heads/fix-typo').trim()).toBe(s.prHeadSha)
  })
})
