import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RuntimeGitSyncCommands } from '../../runtime/integrations/git/runtime-git-sync-commands'
import { GitPush } from '../../../shared/rpc-contract/source-control/git-params'
import type { GitPushTarget } from '../../../shared/worktree/types'
import { sendMobileGitRequest } from '../../../../mobile/src/source-control/git/mobile-git-remote-request'

const author = { 'user.name': 'T', 'user.email': 't@e.test', 'commit.gpgSign': 'false' }

// A fork-PR workspace as Orca creates it: `worktree add --no-track -b`, with the fork remote
// deferred to the first targeted push and the push target kept only in metadata.
describe('phone Push from a fork-PR workspace (real Git)', () => {
  const roots: string[] = []
  afterEach(() => {
    vi.unstubAllEnvs()
    for (const root of roots.splice(0)) {
      rmSync(root, { recursive: true, force: true })
    }
  })

  function setup() {
    const root = mkdtempSync(join(tmpdir(), 'orca-fork-push-'))
    roots.push(root)
    const noGlobal = join(root, 'no-global')
    vi.stubEnv('GIT_CONFIG_GLOBAL', noGlobal)
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
    vi.stubEnv('HOME', root)
    const env = {
      ...process.env,
      HOME: root,
      GIT_CONFIG_GLOBAL: noGlobal,
      GIT_CONFIG_NOSYSTEM: '1'
    }
    const git = (cwd: string, ...args: string[]) =>
      execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    const configure = (repo: string) => {
      for (const [key, value] of Object.entries(author)) {
        git(repo, 'config', key, value)
      }
    }
    const origin = join(root, 'origin.git')
    const fork = join(root, 'fork.git')
    const seed = join(root, 'seed')
    git(root, 'init', '-q', '--bare', '-b', 'main', origin)
    git(root, 'init', '-q', '--bare', '-b', 'main', fork)
    git(root, 'init', '-q', '-b', 'main', seed)
    configure(seed)
    git(seed, 'commit', '-q', '--allow-empty', '-m', 'init')
    git(seed, 'push', '-q', origin, 'main')
    // The contributor's PR branch lives only on the fork; the base repo has the PR head ref.
    git(seed, 'checkout', '-q', '-b', 'fix-typo')
    git(seed, 'commit', '-q', '--allow-empty', '-m', 'pr work')
    git(seed, 'push', '-q', fork, 'main', 'fix-typo')
    const headSha = git(seed, 'rev-parse', 'HEAD').trim()
    git(seed, 'push', '-q', origin, 'fix-typo:refs/pull/7/head')

    const repo = join(root, 'repo')
    git(root, 'clone', '-q', origin, repo)
    configure(repo)
    git(repo, 'fetch', '-q', 'origin', 'refs/pull/7/head')
    git(repo, 'config', `url.${fork}.insteadOf`, 'https://github.com/contributor/repo.git')
    const wt = join(root, 'wt')
    git(repo, 'worktree', 'add', '-q', '--no-track', '-b', 'contributor/fix-typo', wt, headSha)
    git(wt, 'commit', '-q', '--allow-empty', '-m', 'maintainer follow-up')
    const commands = new RuntimeGitSyncCommands({
      resolveRuntimeGitTarget: async () => ({
        worktree: { path: wt },
        repo: { id: 'repo-1' },
        executionHostId: 'local'
      }),
      persistMaterializedPushTarget: () => {}
    } as never)
    // The host's git.push handler: validate the phone's params, then push.
    const hostGitPush = async (method: string, params: Record<string, unknown>) => {
      expect(method).toBe('git.push')
      const parsed = GitPush.parse(params)
      return commands.pushRuntimeGit(
        parsed.worktree,
        parsed.publish,
        parsed.pushTarget,
        parsed.forceWithLease
      )
    }
    const refs = (bare: string) =>
      git(root, '--git-dir', bare, 'for-each-ref', '--format=%(refname)')
    return {
      hostGitPush,
      origin,
      fork,
      refs,
      wtHead: () => git(wt, 'rev-parse', 'HEAD').trim(),
      git
    }
  }

  it('updates the fork branch and leaves no new branch on origin', async () => {
    const s = setup()
    const pushTarget: GitPushTarget = {
      remoteName: 'contributor-repo',
      branchName: 'fix-typo',
      remoteUrl: 'https://github.com/contributor/repo.git'
    }

    // The Push menu item sends `git.push` with no params of its own.
    await sendMobileGitRequest(
      { send: s.hostGitPush, readPushTarget: async () => pushTarget },
      'repo-1::wt',
      'git.push'
    )

    expect(s.git(s.fork, 'rev-parse', 'refs/heads/fix-typo').trim()).toBe(s.wtHead())
    expect(s.refs(s.origin)).not.toContain('refs/heads/contributor/fix-typo')
  })

  it('still publishes a workspace with no push target to origin', async () => {
    const s = setup()

    await sendMobileGitRequest(
      { send: s.hostGitPush, readPushTarget: async () => null },
      'repo-1::wt',
      'git.push',
      { publish: true }
    )

    expect(s.refs(s.origin)).toContain('refs/heads/contributor/fix-typo')
    expect(s.refs(s.fork)).not.toContain('refs/heads/contributor/fix-typo')
  })
})
