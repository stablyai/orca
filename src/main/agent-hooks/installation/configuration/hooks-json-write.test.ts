import { mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import type * as NodeFs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const realFs: { renameSync: typeof NodeFs.renameSync | null } = vi.hoisted(() => ({
  renameSync: null
}))

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof NodeFs>()
  realFs.renameSync = fs.renameSync
  return { ...fs, renameSync: vi.fn(fs.renameSync) }
})

import { writeHooksJson } from './hooks-json-write'

let dir: string
const platform = process.platform

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'hooks-json-'))
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { configurable: true, value: platform })
  vi.mocked(renameSync).mockImplementation(realFs.renameSync!)
  rmSync(dir, { recursive: true, force: true })
})

// The backup rotate and the async writer already retry; a scanner's momentary lock on the publish used to fail the install.
it('publishes through a transient Windows rename EPERM', () => {
  Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
  const target = join(dir, 'hooks.json')
  writeFileSync(target, '{ "orca":"old" }\n')
  let refused = false
  vi.mocked(renameSync).mockImplementation((from, to) => {
    if (to === target && !refused) {
      refused = true
      throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' })
    }
    return realFs.renameSync!(from, to)
  })

  writeHooksJson(target, { orca: 'new' })

  expect(readFileSync(target, 'utf8')).toBe('{\n  "orca": "new"\n}\n')
  expect(readFileSync(`${target}.bak`, 'utf8')).toBe('{ "orca":"old" }\n')
  expect(readdirSync(dir).filter((name) => name.endsWith('.tmp'))).toEqual([])
})
