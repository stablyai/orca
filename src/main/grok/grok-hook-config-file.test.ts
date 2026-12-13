import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type * as NodeFsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof NodeFsPromises>()
  return { ...fs, rename: vi.fn(fs.rename) }
})

import { rename } from 'node:fs/promises'
import { writeGrokHookConfigIfUnchanged } from './grok-hook-config-file'

let dir: string
let target: string
const platform = process.platform

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'grok-hook-config-'))
  target = join(dir, 'hooks.json')
  writeFileSync(target, 'old\n')
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { configurable: true, value: platform })
  vi.mocked(rename).mockReset()
  rmSync(dir, { recursive: true, force: true })
})

it('retries a transient Windows lock when holding the config aside', async () => {
  Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
  vi.mocked(rename).mockRejectedValueOnce(
    Object.assign(new Error('EBUSY: resource busy or locked, rename'), { code: 'EBUSY' })
  )

  await expect(writeGrokHookConfigIfUnchanged(target, 'old\n', 'new\n')).resolves.toBe(true)

  expect(readFileSync(target, 'utf8')).toBe('new\n')
  expect(readdirSync(dir)).toEqual(['hooks.json'])
})
