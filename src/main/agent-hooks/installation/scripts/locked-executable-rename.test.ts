import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import type * as NodeFs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const realFs: {
  renameSync: typeof NodeFs.renameSync | null
  rename: typeof NodeFs.promises.rename | null
} = vi.hoisted(() => ({ renameSync: null, rename: null }))

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof NodeFs>()
  realFs.renameSync = fs.renameSync
  realFs.rename = fs.promises.rename
  return { ...fs, renameSync: vi.fn(fs.renameSync) }
})

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof NodeFs>()
  return { ...fs, rename: vi.fn(fs.rename), rm: vi.fn(fs.rm) }
})

import { rename, rm } from 'node:fs/promises'
import { renameOverLockedTarget, renameOverLockedTargetAsync } from './locked-executable-rename'

const eperm = (): Error =>
  Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' })

let dir: string
let target: string
let tmp: string
const platform = process.platform

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'locked-rename-'))
  target = join(dir, 'hook.cmd')
  tmp = join(dir, '.staged.tmp')
  writeFileSync(target, 'old\n')
  writeFileSync(tmp, 'new\n')
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { configurable: true, value: platform })
  vi.mocked(renameSync).mockImplementation(realFs.renameSync!)
  vi.mocked(rename).mockImplementation(realFs.rename!)
  rmSync(dir, { recursive: true, force: true })
})

// Every agent's hook script publishes through here; a scanner's momentary lock must not fail the install.
it('retries a transient Windows EPERM on the publish before giving up', () => {
  Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
  let refused = false
  vi.mocked(renameSync).mockImplementation((from, to) => {
    if (to === target && !refused) {
      refused = true
      throw eperm()
    }
    return realFs.renameSync!(from, to)
  })

  renameOverLockedTarget(tmp, target, false)

  expect(readFileSync(target, 'utf8')).toBe('new\n')
  expect(existsSync(tmp)).toBe(false)
})

it('still moves a persistently locked executable aside after the retries', () => {
  Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
  vi.mocked(renameSync).mockImplementation((from, to) => {
    if (to === target && existsSync(target)) {
      throw eperm()
    }
    return realFs.renameSync!(from, to)
  })

  renameOverLockedTarget(tmp, target, true)

  expect(readFileSync(target, 'utf8')).toBe('new\n')
  expect(readFileSync(`${target}.old`, 'utf8')).toBe('old\n')
})

it('retries the async publish too', async () => {
  Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
  let refused = false
  vi.mocked(rename).mockImplementation(async (from, to) => {
    if (to === target && !refused) {
      refused = true
      throw eperm()
    }
    return realFs.rename!(from, to)
  })

  await renameOverLockedTargetAsync(tmp, target, false)

  expect(readFileSync(target, 'utf8')).toBe('new\n')
})

it('retries a transient lock on the async aside cleanup', async () => {
  Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
  writeFileSync(`${target}.old`, 'stale\n')
  let removeRefused = false
  vi.mocked(rm).mockImplementation(async (path, options) => {
    if (path === `${target}.old` && !removeRefused) {
      removeRefused = true
      throw eperm()
    }
    rmSync(path, options)
  })
  vi.mocked(rename).mockImplementation(async (from, to) => {
    if (to === target && existsSync(target)) {
      throw eperm()
    }
    return realFs.rename!(from, to)
  })

  await renameOverLockedTargetAsync(tmp, target, true)

  expect(readFileSync(target, 'utf8')).toBe('new\n')
  expect(readFileSync(`${target}.old`, 'utf8')).toBe('old\n')
})
