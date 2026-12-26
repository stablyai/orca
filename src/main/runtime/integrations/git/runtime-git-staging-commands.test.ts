import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeGitTarget } from './runtime-git-command-target'
import { RuntimeGitStagingCommands } from './runtime-git-staging-commands'

describe.skipIf(process.platform === 'win32')('RuntimeGitStagingCommands (real Git)', () => {
  let repo: string
  let child: string

  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' })
  const read = (file: string) => readFileSync(join(repo, file), 'utf8')

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), 'orca-runtime-staging-'))
    child = `${repo}-child`
    vi.stubEnv('GIT_CONFIG_GLOBAL', join(repo, 'no-global'))
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
    git('init', '-q')
    mkdirSync(join(repo, 'a'))
    for (const file of ['a\\b.txt', 'a/b.txt']) {
      writeFileSync(join(repo, file), 'committed\n')
    }
    git('add', '.')
    git('-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'init')
    for (const file of ['a\\b.txt', 'a/b.txt']) {
      writeFileSync(join(repo, file), 'edited\n')
    }
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(repo, { recursive: true, force: true })
    rmSync(child, { recursive: true, force: true })
  })

  function commands(): RuntimeGitStagingCommands {
    const info = { path: repo, head: '', branch: 'main', isBare: false, isMainWorktree: true }
    const worktree: RuntimeGitTarget['worktree'] = {
      ...info,
      git: info,
      id: 'wt-1',
      repoId: 'repo-1',
      displayName: 'repo',
      comment: '',
      linkedIssue: null,
      linkedPR: null,
      linkedLinearIssue: null,
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 0
    }
    return new RuntimeGitStagingCommands({
      resolveRuntimeGitTarget: async (selector) => ({
        worktree: selector === 'wt-child' ? { ...worktree, id: selector, path: child } : worktree,
        executionHostId: 'local'
      }),
      getRuntimeSettings: () => {
        throw new Error('not used')
      }
    })
  }

  it('stages and discards a\\b.txt without touching a/b.txt', async () => {
    await commands().stageRuntimeGitPath('wt-1', 'a\\b.txt')
    expect(git('diff', '--cached', '--name-only', '-z')).toBe('a\\b.txt\0')

    git('reset', '-q')
    await commands().discardRuntimeGitPath('wt-1', 'a\\b.txt')
    expect([read('a\\b.txt'), read('a/b.txt')]).toEqual(['committed\n', 'edited\n'])
  })

  it('answers a repeated copy request with the first copy, so no agent starts while it runs', async () => {
    git('worktree', 'add', '-q', '-b', 'child', child)
    writeFileSync(join(repo, 'new.txt'), 'new\n')
    const staging = commands()
    const carry = (request: { clientMutationId: string; replayOnly?: boolean }) =>
      staging.carryRuntimeWorkingTreeChanges('wt-1', 'wt-child', request)
    const check = { clientMutationId: 'request-1', replayOnly: true }
    const copied = { ok: true, trackedChanges: true, untrackedCopied: 1 }

    await expect(carry(check)).rejects.toMatchObject({ code: 'retry_not_replayable' })
    expect(git('-C', child, 'status', '--porcelain')).toBe('')
    expect(await Promise.all([carry({ clientMutationId: 'request-1' }), carry(check)])).toEqual([
      copied,
      copied
    ])
    expect(await carry(check)).toEqual(copied)
  })

  it('copies nothing into another workspace that took the path of the requested one', async () => {
    git('worktree', 'add', '-q', '-b', 'child', child)

    expect(
      await commands().carryRuntimeWorkingTreeChanges('wt-1', 'wt-child', {
        clientMutationId: 'request-1',
        targetInstanceId: 'replaced'
      })
    ).toEqual({ ok: false, reason: 'worktree_unavailable' })
    expect(git('-C', child, 'status', '--porcelain')).toBe('')
  })
})
