import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { resolveConflict } from './staging'

let repo: string
// Git C-quotes this name in status output even with core.quotePath=false.
const QUOTED = 'say "hi".ts'
const FILES = ['a.ts', QUOTED]

function writeAll(text: string): void {
  for (const file of FILES) {
    writeFileSync(join(repo, 'pkg', file), text)
  }
}

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: 'pipe' })
}

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'orca-resolve-subfolder-'))
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(repo, 'no-global-config'))
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  git('init', '--quiet', '--initial-branch=main')
  git('config', 'user.name', 'Orca')
  git('config', 'user.email', 'orca@example.test')
  git('config', 'commit.gpgSign', 'false')
  mkdirSync(join(repo, 'pkg'))
  writeAll('base\n')
  git('add', '-A')
  git('commit', '--quiet', '-m', 'base')
  git('checkout', '--quiet', '-b', 'feature')
  writeAll('feature\n')
  git('commit', '--quiet', '-am', 'feature')
  git('checkout', '--quiet', 'main')
  writeAll('main\n')
  git('commit', '--quiet', '-am', 'main')
  expect(() => git('merge', '--quiet', 'feature')).toThrow()
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(repo, { recursive: true, force: true })
})

it('marks a conflict resolved from a subfolder workspace', async () => {
  writeFileSync(join(repo, 'pkg/a.ts'), 'resolved\n')

  await resolveConflict(join(repo, 'pkg'), 'a.ts', 'mark_resolved')

  expect(git('ls-files', '--unmerged', '--', 'pkg/a.ts')).toBe('')
  expect(git('show', ':pkg/a.ts')).toBe('resolved\n')
})

it('marks a conflict resolved on a name Git quotes', async () => {
  writeFileSync(join(repo, 'pkg', QUOTED), 'resolved\n')

  await resolveConflict(join(repo, 'pkg'), QUOTED, 'mark_resolved')

  expect(git('ls-files', '--unmerged', '--', `pkg/${QUOTED}`)).toBe('')
  expect(git('show', `:pkg/${QUOTED}`)).toBe('resolved\n')
})

it('keeps a deletion from a subfolder workspace', async () => {
  unlinkSync(join(repo, 'pkg/a.ts'))

  await resolveConflict(join(repo, 'pkg'), 'a.ts', 'keep_deletion')

  expect(git('ls-files', '--unmerged', '--', 'pkg/a.ts')).toBe('')
  expect(git('ls-files', '--stage', '--', 'pkg/a.ts')).toBe('')
})
