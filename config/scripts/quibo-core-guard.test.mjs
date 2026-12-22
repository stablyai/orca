import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { findCoreTouches } from './quibo-core-guard.mjs'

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
  repo = mkdtempSync(join(tmpdir(), 'quibo-core-guard-'))
  git('init', '-q', '-b', 'main')
  commit({ 'src/main/core.ts': 'a', 'src/main/gone.ts': 'a' })
  git('branch', 'upstream')
})

afterEach(() => rmSync(repo, { recursive: true, force: true }))

it('reports only fork changes outside Quibo-owned paths, measured from the merge base', () => {
  git('rm', '-q', 'src/main/gone.ts')
  commit({
    'src/main/core.ts': 'b',
    'src/main/añadido file.ts': 'a',
    'src/packages/quibo/src/a.ts': 'a',
    'src/packages/quibo-engine/src/a.ts': 'a',
    'src/main/notion-other/a.ts': 'a',
    'src/main/notion/a.ts': 'a',
    'src/main/quibo-usage/a.ts': 'a',
    'resources/plugins/launch/quibo.quibo-factory/a.ts': 'a',
    'docs/quibo/A.md': 'a'
  })
  git('checkout', '-q', 'upstream')
  commit({ 'src/main/upstream-only.ts': 'a' })
  git('checkout', '-q', 'main')

  expect(findCoreTouches({ cwd: repo, upstream: 'upstream' })).toEqual({
    modified: ['src/main/core.ts', 'src/main/gone.ts'],
    added: ['src/main/añadido file.ts', 'src/main/notion-other/a.ts']
  })
})
