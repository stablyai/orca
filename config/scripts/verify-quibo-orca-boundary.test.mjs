import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { findBoundaryViolations } from './verify-quibo-orca-boundary.mjs'

let repo

const git = (...args) =>
  execFileSync(
    'git',
    ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args],
    { cwd: repo, stdio: 'pipe' }
  )

function commit(files) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true })
    writeFileSync(join(repo, path), content)
  }
  git('add', '-A')
  git('commit', '-qm', 'c')
}

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'quibo-orca-boundary-'))
  git('init', '-q', '-b', 'main')
})

afterEach(() => rmSync(repo, { recursive: true, force: true }))

it('flags core changes outside the base allowlist, even when the change allowlists itself', () => {
  commit({
    'config/quibo-orca-hooks-allowlist.txt': '# hooks\r\nsrc/hook.ts\r\nsrc/locales/\r\n',
    'src/hook.ts': 'a',
    'src/core.ts': 'a',
    'src/gone.ts': 'a'
  })
  git('branch', 'base')
  git('rm', '-q', 'src/gone.ts')
  commit({
    'config/quibo-orca-hooks-allowlist.txt': 'src/core.ts\n',
    'src/hook.ts': 'b',
    'src/hook.tsx': 'a',
    'src/locales/en.json': 'a',
    'src/core.ts': 'b',
    'src/packages/quibo/a.ts': 'a'
  })

  expect(findBoundaryViolations({ cwd: repo, base: 'base' })).toEqual([
    'src/core.ts',
    'src/gone.ts',
    'src/hook.tsx'
  ])
})
