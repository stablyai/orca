import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { withoutUpstreamIdenticalFiles } from './upstream-identical-files.mjs'

const roots = []
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

// A repo whose one commit stands in for the merged upstream tree, then a working tree that resolves on top of it.
function repoWithUpstream() {
  const root = mkdtempSync(path.join(tmpdir(), 'upstream-identical-'))
  roots.push(root)
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
  git('init', '-q')
  writeFileSync(path.join(root, 'upstream.ts'), 'export const a = 1\n')
  writeFileSync(path.join(root, 'resolved.ts'), 'export const b = 1\n')
  git('add', '.')
  git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'upstream')
  writeFileSync(path.join(root, 'resolved.ts'), 'export const b = 2\n')
  writeFileSync(path.join(root, 'cloud.ts'), 'export const c = 1\n')
  git('add', 'cloud.ts')
  return { root, upstream: git('rev-parse', 'HEAD') }
}

describe('withoutUpstreamIdenticalFiles', () => {
  it('keeps only files that differ from the merged upstream tree', () => {
    const { root, upstream } = repoWithUpstream()
    expect(
      withoutUpstreamIdenticalFiles(root, ['upstream.ts', 'resolved.ts', 'cloud.ts'], upstream)
    ).toEqual(['resolved.ts', 'cloud.ts'])
  })

  it('passes every file through when no upstream is set', () => {
    const { root } = repoWithUpstream()
    expect(withoutUpstreamIdenticalFiles(root, ['upstream.ts', 'cloud.ts'], '')).toEqual([
      'upstream.ts',
      'cloud.ts'
    ])
  })
})
