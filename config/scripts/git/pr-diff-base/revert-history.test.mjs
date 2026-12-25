import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { runGit } from './changed-sources.mjs'
import { dropReverts } from './revert-history.mjs'

let directory
beforeEach(() => {
  directory = mkdtempSync(path.join(tmpdir(), 'orca-revert-history-'))
})
afterEach(() => rmSync(directory, { recursive: true, force: true }))

it('recognizes a revert older than a shallow clone, and says when history cannot tell', () => {
  const origin = path.join(directory, 'origin')
  runGit(directory, ['init', '--quiet', origin])
  runGit(origin, ['config', 'uploadpack.allowFilter', 'true'])
  runGit(origin, ['config', 'uploadpack.allowAnySHA1InWant', 'true'])
  for (const source of ['removed long ago\n', 'second\n', 'third\n']) {
    writeFileSync(path.join(origin, 'a.ts'), source)
    runGit(origin, ['add', '.'])
    const author = ['-c', 'user.name=t', '-c', 'user.email=t@example.com']
    runGit(origin, [...author, 'commit', '--quiet', '--no-verify', '-m', 'edit'])
  }
  const clone = path.join(directory, 'clone')
  runGit(directory, ['clone', '--quiet', '--depth=1', pathToFileURL(origin).href, clone])
  const base = runGit(clone, ['rev-parse', 'HEAD']).trim()
  const findings = ['removed long ago', 'never there'].map((text) => ({
    text,
    restores: [{ file: 'a.ts', text }]
  }))
  const kept = (mayFetch) =>
    dropReverts(clone, base, findings, { mayFetch }).map(({ text, isRevert }) => [text, isRevert])
  const unknown = [
    ['removed long ago', null],
    ['never there', null]
  ]

  expect(kept(false)).toEqual(unknown)
  expect(kept(true)).toEqual([['never there', false]])
  runGit(clone, ['remote', 'set-url', 'origin', path.join(directory, 'unreachable')])
  expect(kept(true)).toEqual(unknown)
})
