import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GIT_STAGE_BRANCH_CHANGED_ERROR } from '#shared/rpc-contract/source-control/git-core-params'
import type { RuntimeGitTarget } from './runtime-git-command-target'
import { RuntimeGitStagingCommands } from './runtime-git-staging-commands'

describe.skipIf(process.platform === 'win32')('RuntimeGitStagingCommands (real Git)', () => {
  let repo: string

  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' })
  const read = (file: string) => readFileSync(join(repo, file), 'utf8')

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), 'orca-runtime-staging-'))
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
      resolveRuntimeGitTarget: async () => ({ worktree, executionHostId: 'local' }),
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

  it('refuses stage and unstage when expectedBranch does not match HEAD', async () => {
    const currentBranch = git('symbolic-ref', '--short', 'HEAD').trim()
    await expect(commands().stageRuntimeGitPath('wt-1', 'a/b.txt', 'other-branch')).rejects.toThrow(
      GIT_STAGE_BRANCH_CHANGED_ERROR
    )
    expect(git('diff', '--cached', '--name-only')).toBe('')

    await expect(
      commands().bulkStageRuntimeGitPaths('wt-1', ['a/b.txt'], undefined, 'other-branch')
    ).rejects.toThrow(GIT_STAGE_BRANCH_CHANGED_ERROR)
    expect(git('diff', '--cached', '--name-only')).toBe('')

    await commands().stageRuntimeGitPath('wt-1', 'a/b.txt', currentBranch)
    expect(git('diff', '--cached', '--name-only').trim()).toBe('a/b.txt')

    await expect(
      commands().unstageRuntimeGitPath('wt-1', 'a/b.txt', 'other-branch')
    ).rejects.toThrow(GIT_STAGE_BRANCH_CHANGED_ERROR)
    await expect(
      commands().bulkUnstageRuntimeGitPaths('wt-1', ['a/b.txt'], 'other-branch')
    ).rejects.toThrow(GIT_STAGE_BRANCH_CHANGED_ERROR)
    expect(git('diff', '--cached', '--name-only').trim()).toBe('a/b.txt')

    await commands().unstageRuntimeGitPath('wt-1', 'a/b.txt', currentBranch)
    expect(git('diff', '--cached', '--name-only')).toBe('')
  })

  it('refuses stage on detached HEAD when expectedBranch is provided', async () => {
    git('checkout', '-q', '--detach', 'HEAD')
    await expect(commands().stageRuntimeGitPath('wt-1', 'a/b.txt', 'main')).rejects.toThrow(
      GIT_STAGE_BRANCH_CHANGED_ERROR
    )
    expect(git('diff', '--cached', '--name-only')).toBe('')
  })
})
