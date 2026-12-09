import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { BranchSwitchTarget } from '../../../../shared/git/branch-switch-target'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import { BranchSwitchRefusedError } from '../../../git/worktrees/checkout/branch-switch'
import type { RuntimeGitCommandHost } from './runtime-git-command-target'
import { RuntimeGitStatusCommands } from './runtime-git-status-commands'

installRealWorkerThreadChildProcesses()

const savedEnv = { ...process.env }

beforeAll(() => {
  process.env.GIT_CONFIG_GLOBAL = '/dev/null'
  process.env.GIT_CONFIG_NOSYSTEM = '1'
})

afterAll(() => {
  process.env = savedEnv
})

describe('switching branches over local ignored files', () => {
  const tempPaths: string[] = []

  afterEach(() => {
    for (const path of tempPaths.splice(0)) {
      rmSync(path, { recursive: true, force: true })
    }
  })

  function git(cwd: string, ...args: string[]): string {
    return execFileSync('git', args, { cwd, encoding: 'utf8' })
  }

  // `main` ignores *.env and cache/; `feat` force-adds local.env and a file named cache,
  // which git still lets a branch track.
  function createRepo(localFiles: Record<string, string>): string {
    const repoPath = realpathSync(mkdtempSync(join(tmpdir(), 'switch-ignored-')))
    tempPaths.push(repoPath)
    git(repoPath, 'init', '-q', '-b', 'main')
    git(repoPath, 'config', 'user.email', 'dev@example.test')
    git(repoPath, 'config', 'user.name', 'Dev')
    writeFileSync(join(repoPath, '.gitignore'), '*.env\ncache/\n')
    writeFileSync(join(repoPath, 'a.txt'), 'base\n')
    git(repoPath, 'add', '.gitignore', 'a.txt')
    git(repoPath, 'commit', '-q', '-m', 'base')
    git(repoPath, 'checkout', '-q', '-b', 'feat')
    writeFileSync(join(repoPath, 'local.env'), 'SHARED=1\n')
    writeFileSync(join(repoPath, 'cache'), 'not a directory\n')
    git(repoPath, 'add', '-f', 'local.env', 'cache')
    git(repoPath, 'commit', '-q', '-m', 'track local.env and cache on feat')
    git(repoPath, 'checkout', '-q', 'main')
    for (const [name, content] of Object.entries(localFiles)) {
      mkdirSync(dirname(join(repoPath, name)), { recursive: true })
      writeFileSync(join(repoPath, name), content)
    }
    return repoPath
  }

  function commandsFor(repoPath: string): RuntimeGitStatusCommands {
    const info: GitWorktreeInfo = {
      path: repoPath,
      head: git(repoPath, 'rev-parse', 'HEAD').trim(),
      branch: 'refs/heads/main',
      isBare: false,
      isMainWorktree: true
    }
    const host: RuntimeGitCommandHost = {
      resolveRuntimeGitTarget: async () => ({
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        worktree: {
          ...info,
          id: `repo-1::${repoPath}`,
          repoId: 'repo-1',
          git: info,
          displayName: 'main',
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
      }),
      getRuntimeSettings: () => ({})
    }
    return new RuntimeGitStatusCommands(host)
  }

  const feat: BranchSwitchTarget = { kind: 'local', name: 'feat' }

  type Row = {
    name: string
    localFiles: Record<string, string>
    target: BranchSwitchTarget
    refusal: string | null
    branch: string
    file: [string, string]
  }

  it.each<Row>([
    {
      name: 'refuses when the target tracks a file that is ignored here, and keeps the file',
      localFiles: { 'local.env': 'MY_SECRET=keep-me\n' },
      target: feat,
      refusal: 'Move or delete local.env before switching branches.',
      branch: 'main',
      file: ['local.env', 'MY_SECRET=keep-me\n']
    },
    {
      name: 'refuses when the target tracks a file where an ignored directory is, and keeps it',
      localFiles: { 'cache/entry': 'MY_CACHE=keep-me\n' },
      target: feat,
      refusal: 'Move or delete cache before switching branches.',
      branch: 'main',
      file: ['cache/entry', 'MY_CACHE=keep-me\n']
    },
    {
      name: 'switches to a branch that adds a file nothing local is in the way of',
      localFiles: {},
      target: feat,
      refusal: null,
      branch: 'feat',
      file: ['local.env', 'SHARED=1\n']
    },
    {
      name: 'leaves an ignored file the target does not track alone',
      localFiles: { 'cache.env': 'MY_CACHE=keep-me\n' },
      target: feat,
      refusal: null,
      branch: 'feat',
      file: ['cache.env', 'MY_CACHE=keep-me\n']
    },
    {
      name: 'keeps an ignored file when creating a branch from the current one',
      localFiles: { 'local.env': 'MY_SECRET=keep-me\n' },
      target: { kind: 'new', name: 'topic' },
      refusal: null,
      branch: 'topic',
      file: ['local.env', 'MY_SECRET=keep-me\n']
    }
  ])('$name', async ({ localFiles, target, refusal, branch, file }) => {
    const repoPath = createRepo(localFiles)
    expect(git(repoPath, 'status', '--porcelain')).toBe('')

    const switching = commandsFor(repoPath).switchRuntimeGitBranch(`repo-1::${repoPath}`, target)

    if (refusal) {
      await expect(switching).rejects.toThrow(BranchSwitchRefusedError)
      await expect(switching).rejects.toThrow(refusal)
    } else {
      await expect(switching).resolves.toMatchObject({ ok: true, branch })
    }
    expect(git(repoPath, 'branch', '--show-current').trim()).toBe(branch)
    expect(readFileSync(join(repoPath, file[0]), 'utf8')).toBe(file[1])
  })
  it('refuses the phone checkout the same way', async () => {
    const repoPath = createRepo({ 'local.env': 'MY_SECRET=keep-me\n' })

    await expect(
      commandsFor(repoPath).checkoutRuntimeGitBranch(`repo-1::${repoPath}`, 'feat')
    ).rejects.toThrow('Move or delete local.env before switching branches.')
    expect(git(repoPath, 'branch', '--show-current').trim()).toBe('main')
    expect(readFileSync(join(repoPath, 'local.env'), 'utf8')).toBe('MY_SECRET=keep-me\n')
  })
})
