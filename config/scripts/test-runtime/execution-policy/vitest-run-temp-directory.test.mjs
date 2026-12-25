import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createRunTempDirectory } from './vitest-run-temp-directory.mjs'

let base

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 't-'))
})

afterEach(() => {
  rmSync(base, { recursive: true, force: true })
})

// Data loss: a launcher used to delete a concurrent run's directory when it could not see that run's pid.
it('leaves every other run directory alone when a run starts and ends', () => {
  const first = createRunTempDirectory({ base })
  writeFileSync(join(first.path, 'in-use'), '')
  const unknownOwner = join(base, 'ovzzzzzz')
  mkdirSync(unknownOwner)
  writeFileSync(join(unknownOwner, '.orca-vitest-run'), '')

  const second = createRunTempDirectory({ base })
  writeFileSync(join(second.path, 'leaked'), '')

  expect(second.remove()).toBeNull()
  expect(existsSync(second.path)).toBe(false)
  expect(existsSync(join(first.path, 'in-use'))).toBe(true)
  expect(existsSync(unknownOwner)).toBe(true)
})

it('keeps and reports a directory that replaced its own', () => {
  const run = createRunTempDirectory({ base })
  renameSync(run.path, join(base, 'moved'))
  mkdirSync(run.path)
  writeFileSync(join(run.path, 'not-ours'), '')

  expect(run.remove()).toContain(run.path)
  expect(existsSync(join(run.path, 'not-ours'))).toBe(true)
})
