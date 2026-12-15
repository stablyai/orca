import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getLocalGitCapabilityCache } from '../../command-runner/host-routing/git-capability-state'
import { getStatus } from './status-read'

let repo: string

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'orca-status-line-stats-'))
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(repo, 'no-global-config'))
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  git('init', '--quiet', '--initial-branch=main')
  git('config', 'user.name', 'Orca')
  git('config', 'user.email', 'orca@example.test')
  git('config', 'commit.gpgSign', 'false')
  mkdirSync(join(repo, 'pkg'))
  writeFileSync(join(repo, 'pkg/a.ts'), 'one\n')
  writeFileSync(join(repo, 'top.ts'), 'one\n')
  git('add', '-A')
  git('commit', '--quiet', '-m', 'base')
  appendFileSync(join(repo, 'pkg/a.ts'), 'two\n')
  appendFileSync(join(repo, 'top.ts'), 'two\n')
})

afterEach(() => {
  vi.unstubAllEnvs()
  getLocalGitCapabilityCache().clear()
  rmSync(repo, { recursive: true, force: true })
})

function git(...args: string[]): void {
  execFileSync('git', args, { cwd: repo, stdio: 'pipe' })
}

async function lineStats(workspace: string): Promise<Record<string, [unknown, unknown]>> {
  const status = await getStatus(workspace, { includeLineStats: true })
  return Object.fromEntries(
    status.entries.map((entry) => [`${entry.area} ${entry.path}`, [entry.added, entry.removed]])
  )
}

it('counts lines for unstaged rows in a subfolder workspace', async () => {
  expect((await lineStats(join(repo, 'pkg')))['unstaged a.ts']).toEqual([1, 0])
})

it('counts lines for staged rows in a subfolder workspace', async () => {
  git('add', 'pkg/a.ts')
  expect((await lineStats(join(repo, 'pkg')))['staged a.ts']).toEqual([1, 0])
})

it('counts lines for every row at the repository root', async () => {
  expect(await lineStats(repo)).toEqual({
    'unstaged pkg/a.ts': [1, 0],
    'unstaged top.ts': [1, 0]
  })
})
