import {
  chmodSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import * as fsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof fsPromises>()
  return { ...fs, rename: vi.fn(fs.rename) }
})

import { writeHooksJsonIfUnchangedAsync } from './hooks-json-write'

let dir: string
const platform = process.platform

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'hooks-json-async-'))
})
afterEach(() => {
  Object.defineProperty(process, 'platform', { configurable: true, value: platform })
  vi.mocked(fsPromises.rename).mockRestore()
  rmSync(dir, { recursive: true, force: true })
})

it.skipIf(process.platform === 'win32')(
  'keeps a symlink, private permissions, and the exact prior generation as backup',
  async () => {
    const target = join(dir, 'target.json')
    const link = join(dir, 'hooks.json')
    writeFileSync(target, '{ "user":1e1, "orca":"old" }\n')
    chmodSync(target, 0o600)
    symlinkSync(target, link)

    await writeHooksJsonIfUnchangedAsync(
      link,
      '{ "user":1e1, "orca":"old" }\n',
      '{ "user":1e1, "orca":"new" }\n'
    )

    expect(lstatSync(link).isSymbolicLink()).toBe(true)
    expect(readFileSync(target, 'utf8')).toBe('{ "user":1e1, "orca":"new" }\n')
    expect(readFileSync(`${target}.bak`, 'utf8')).toBe('{ "user":1e1, "orca":"old" }\n')
    expect(statSync(target).mode & 0o777).toBe(0o600)
  }
)

it('preserves a concurrent save while a Windows publication retry yields', async () => {
  Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
  const target = join(dir, 'hooks.json')
  writeFileSync(target, '{ "orca":"old" }\n')
  vi.mocked(fsPromises.rename).mockImplementationOnce(async () => {
    writeFileSync(target, '{ "user":"newer save" }\n')
    throw Object.assign(new Error('busy'), { code: 'EBUSY' })
  })

  await expect(
    writeHooksJsonIfUnchangedAsync(target, '{ "orca":"old" }\n', '{ "orca":"new" }\n')
  ).rejects.toThrow('changed while Orca was updating it')

  expect(readFileSync(target, 'utf8')).toBe('{ "user":"newer save" }\n')
})
