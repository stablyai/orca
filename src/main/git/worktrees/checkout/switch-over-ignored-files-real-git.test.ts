import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { getStatus } from '../../source-control/status/status-read'
import { BranchSwitchRefusedError, switchBranchGuarded } from './branch-switch'
import { checkoutBranch } from './checkout'

installRealWorkerThreadChildProcesses()

let repo = ''

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim()
}

function switchToFeat() {
  return switchBranchGuarded(
    repo,
    'feat',
    {},
    {
      getStatus: () => getStatus(repo, { includeLineStats: false }),
      checkout: (branch) => checkoutBranch(repo, branch),
      getAgentBlocker: async () => null
    }
  )
}

// `main` ignores *.env and cache/; `feat` tracks local.env and a file named cache.
beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'orca-switch-ignored-'))
  git('init', '-q')
  git('symbolic-ref', 'HEAD', 'refs/heads/main')
  git('config', 'user.email', 'dev@example.invalid')
  git('config', 'user.name', 'Dev')
  git('config', 'core.autocrlf', 'false')
  git('config', 'core.hooksPath', join(repo, '.git', 'no-hooks'))
  writeFileSync(join(repo, '.gitignore'), '*.env\ncache/\n')
  git('add', '.')
  git('commit', '-q', '-m', 'base')
  git('checkout', '-q', '-b', 'feat')
  writeFileSync(join(repo, 'local.env'), 'SHARED=1\n')
  writeFileSync(join(repo, 'cache'), 'a file\n')
  git('add', '-f', 'local.env', 'cache')
  git('commit', '-q', '-m', 'track ignored paths')
  git('checkout', '-q', 'main')
})

afterEach(() => {
  rmSync(repo, { recursive: true, force: true })
})

describe('switching to a branch that tracks a path ignored here', () => {
  it.each([
    { ignored: 'local.env', named: 'local.env' },
    { ignored: 'cache/entry', named: 'cache' }
  ])('refuses, names $named and keeps $ignored', async ({ ignored, named }) => {
    mkdirSync(join(repo, 'cache'), { recursive: true })
    writeFileSync(join(repo, ignored), 'MINE=1\n')

    await expect(switchToFeat()).rejects.toThrow(
      new BranchSwitchRefusedError(
        `Move or delete ${named} before switching branches. The branch you are switching to has its own copy and would replace it.`
      )
    )
    expect(git('branch', '--show-current')).toBe('main')
    expect(readFileSync(join(repo, ignored), 'utf8')).toBe('MINE=1\n')
  })

  it('switches when no ignored file is in the way, and leaves the others alone', async () => {
    writeFileSync(join(repo, 'other.env'), 'MINE=1\n')
    expect((await switchToFeat()).branch).toBe('feat')
    expect(readFileSync(join(repo, 'other.env'), 'utf8')).toBe('MINE=1\n')
  })
})
