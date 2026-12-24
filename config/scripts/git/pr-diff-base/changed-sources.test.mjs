import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { runGit, wasInFileBefore } from './changed-sources.mjs'

let directory
beforeEach(() => {
  directory = mkdtempSync(path.join(tmpdir(), 'orca-changed-sources-'))
})
afterEach(() => rmSync(directory, { recursive: true, force: true }))

it('recognizes a revert of text older than a shallow clone', () => {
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
  const wasBefore = (text, fetchHistory) =>
    wasInFileBefore(clone, base, 'a.ts', text, { fetchHistory })

  expect(wasBefore('removed long ago', false)).toBe(false)
  expect(wasBefore('never there', true)).toBe(false)
  expect(wasBefore('removed long ago', true)).toBe(true)
})
