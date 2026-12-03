import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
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

const realFs: {
  rename: typeof fsPromises.rename | null
  stat: typeof fsPromises.stat | null
  link: typeof fsPromises.link | null
} = vi.hoisted(() => ({ rename: null, stat: null, link: null }))

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof fsPromises>()
  realFs.rename = fs.rename
  realFs.stat = fs.stat
  realFs.link = fs.link
  return {
    ...fs,
    rename: vi.fn(fs.rename),
    stat: vi.fn(fs.stat),
    link: vi.fn(fs.link)
  }
})

import { writeHooksJsonAsync } from './hooks-json-write-async'
import { getHookConfigFailure } from './hook-config-failure'
import { readHooksJsonWithRaw } from './hooks-json-read'

let dir: string
const platform = process.platform

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'hooks-json-async-'))
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { configurable: true, value: platform })
  vi.mocked(fsPromises.rename).mockImplementation(realFs.rename!)
  vi.mocked(fsPromises.stat).mockImplementation(realFs.stat!)
  vi.mocked(fsPromises.link).mockImplementation(realFs.link!)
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

    await writeHooksJsonAsync(
      link,
      {},
      {
        expectedRaw: '{ "user":1e1, "orca":"old" }\n',
        serialized: '{ "user":1e1, "orca":"new" }\n'
      }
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
  let injected = false
  vi.mocked(fsPromises.rename).mockImplementation(async (from, to) => {
    if (to === target && !injected) {
      injected = true
      writeFileSync(target, '{ "user":"newer save" }\n')
      throw Object.assign(new Error('busy'), { code: 'EBUSY' })
    }
    return realFs.rename!(from, to)
  })

  await expect(
    writeHooksJsonAsync(
      target,
      {},
      { expectedRaw: '{ "orca":"old" }\n', serialized: '{ "orca":"new" }\n' }
    ).catch((error: unknown) => {
      expect(getHookConfigFailure(error)).toEqual({ configPath: target, failureKind: 'race' })
      throw error
    })
  ).rejects.toThrow('changed while Orca was updating it')

  expect(readFileSync(target, 'utf8')).toBe('{ "user":"newer save" }\n')
})

it('reports the actual settings path when an atomic publish is denied', async () => {
  const target = join(dir, 'hooks.json')
  const original = '{ "user":"original" }\n'
  writeFileSync(target, original)
  vi.mocked(fsPromises.rename).mockImplementation(async (from, to) => {
    if (to === target) {
      throw Object.assign(new Error('permission denied'), { code: 'EACCES' })
    }
    return realFs.rename!(from, to)
  })

  await expect(
    writeHooksJsonAsync(target, { user: 'updated' }).catch((error: unknown) => {
      expect(getHookConfigFailure(error)).toEqual({ configPath: target, failureKind: 'write' })
      throw error
    })
  ).rejects.toMatchObject({ code: 'EACCES' })
  expect(readFileSync(target, 'utf8')).toBe(original)
})

it('distinguishes malformed JSON from a valid but unsupported settings shape', () => {
  const target = join(dir, 'settings.json')
  writeFileSync(target, '{ "hooks": }')
  expect(readHooksJsonWithRaw(target)).toMatchObject({ config: null, failureKind: 'parse' })

  writeFileSync(target, '[]')
  expect(readHooksJsonWithRaw(target)).toEqual({ raw: '[]', config: null })
})

it('publishes over a read-only existing hooks.json.bak on Windows', async () => {
  Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
  const target = join(dir, 'hooks.json')
  const backup = `${target}.bak`
  writeFileSync(target, '{ "orca":"old" }\n')
  writeFileSync(backup, '{ "orca":"older" }\n')
  chmodSync(backup, 0o444)

  vi.mocked(fsPromises.rename).mockImplementation(async (from, to) => {
    // Windows NTFS refuses rename over a read-only destination; enforce that on POSIX hosts too.
    if (to === backup && existsSync(backup) && (statSync(backup).mode & 0o200) === 0) {
      throw Object.assign(new Error('read-only backup'), { code: 'EPERM' })
    }
    return realFs.rename!(from, to)
  })

  await writeHooksJsonAsync(
    target,
    {},
    { expectedRaw: '{ "orca":"old" }\n', serialized: '{ "orca":"new" }\n' }
  )

  expect(readFileSync(target, 'utf8')).toBe('{ "orca":"new" }\n')
  expect(readFileSync(backup, 'utf8')).toBe('{ "orca":"old" }\n')
  expect(statSync(backup).mode & 0o200).not.toBe(0)
})

it('uses kernel-atomic create-only publish when expectedRaw is null so racing creators never lose a write', async () => {
  for (let round = 0; round < 20; round++) {
    const target = join(dir, `race-create-${round}.json`)
    const results = await Promise.allSettled([
      writeHooksJsonAsync(target, { writer: 'A' }, { expectedRaw: null }),
      writeHooksJsonAsync(target, { writer: 'B' }, { expectedRaw: null })
    ])
    const fulfilled = results.filter((result) => result.status === 'fulfilled')
    const rejected = results.filter((result) => result.status === 'rejected')
    expect(fulfilled, `round ${round}`).toHaveLength(1)
    expect(rejected, `round ${round}`).toHaveLength(1)
    if (rejected[0].status === 'rejected') {
      expect(getHookConfigFailure(rejected[0].reason)).toEqual({
        configPath: target,
        failureKind: 'race'
      })
    }
    const winning = results[0].status === 'fulfilled' ? 'A' : 'B'
    expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({ writer: winning })
  }
})

it('keeps an existing .bak untouched when publish fails on a concurrent edit', async () => {
  Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
  const target = join(dir, 'hooks.json')
  const backup = `${target}.bak`
  writeFileSync(target, '{ "orca":"old" }\n')
  writeFileSync(backup, '{ "known":"good-backup" }\n')

  let injected = false
  vi.mocked(fsPromises.rename).mockImplementation(async (from, to) => {
    if (to === target && !injected) {
      injected = true
      writeFileSync(target, '{ "user":"concurrent" }\n')
      throw Object.assign(new Error('busy'), { code: 'EBUSY' })
    }
    return realFs.rename!(from, to)
  })

  await expect(
    writeHooksJsonAsync(
      target,
      {},
      { expectedRaw: '{ "orca":"old" }\n', serialized: '{ "orca":"new" }\n' }
    )
  ).rejects.toThrow('changed while Orca was updating it')

  expect(readFileSync(target, 'utf8')).toBe('{ "user":"concurrent" }\n')
  expect(readFileSync(backup, 'utf8')).toBe('{ "known":"good-backup" }\n')
})

it('converts concurrent ENOENT deletion during mode lookup into a race error', async () => {
  const target = join(dir, 'hooks.json')
  writeFileSync(target, '{ "orca":"old" }\n')

  vi.mocked(fsPromises.stat).mockImplementationOnce(async (path, options) => {
    if (path === target) {
      rmSync(target)
      throw Object.assign(new Error('missing'), { code: 'ENOENT' })
    }
    return realFs.stat!(path, options)
  })

  await expect(
    writeHooksJsonAsync(
      target,
      {},
      { expectedRaw: '{ "orca":"old" }\n', serialized: '{ "orca":"new" }\n' }
    ).catch((error: unknown) => {
      expect(getHookConfigFailure(error)).toEqual({ configPath: target, failureKind: 'race' })
      throw error
    })
  ).rejects.toThrow('changed while Orca was updating it')
})

it('serializes concurrent existing-file updates so racing writers lose 0 of 20 writes', async () => {
  for (let round = 0; round < 20; round++) {
    const target = join(dir, `race-update-${round}.json`)
    const initial = '{"initial":true}\n'
    writeFileSync(target, initial)
    const results = await Promise.allSettled([
      writeHooksJsonAsync(target, { writer: 'A' }, { expectedRaw: initial }),
      writeHooksJsonAsync(target, { writer: 'B' }, { expectedRaw: initial })
    ])
    const fulfilled = results.filter((result) => result.status === 'fulfilled')
    const rejected = results.filter((result) => result.status === 'rejected')
    expect(fulfilled, `round ${round}`).toHaveLength(1)
    expect(rejected, `round ${round}`).toHaveLength(1)
    if (rejected[0].status === 'rejected') {
      expect(getHookConfigFailure(rejected[0].reason)).toEqual({
        configPath: target,
        failureKind: 'race'
      })
    }
    const winning = results[0].status === 'fulfilled' ? 'A' : 'B'
    expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({ writer: winning })
  }
})

it('rejects a directory .bak before modifying hooks.json and preserves raw non-UTF-8 bytes in .bak', async () => {
  const dirTarget = join(dir, 'dir-bak-hooks.json')
  writeFileSync(dirTarget, '{ "orca":"keep" }\n')
  mkdirSync(`${dirTarget}.bak`)
  await expect(
    writeHooksJsonAsync(dirTarget, { orca: 'new' }, { expectedRaw: '{ "orca":"keep" }\n' })
  ).rejects.toMatchObject({ code: 'EISDIR' })
  expect(readFileSync(dirTarget, 'utf8')).toBe('{ "orca":"keep" }\n')

  const rawTarget = join(dir, 'raw-bytes-hooks.json')
  const rawOriginal = Buffer.concat([
    Buffer.from('{"label":"caf'),
    Buffer.from([0xe9]),
    Buffer.from('"}\n')
  ])
  writeFileSync(rawTarget, rawOriginal)
  await writeHooksJsonAsync(
    rawTarget,
    { label: 'updated' },
    { expectedRaw: rawOriginal.toString('utf8') }
  )
  expect(readFileSync(`${rawTarget}.bak`).equals(rawOriginal)).toBe(true)
})

it('fails cleanly without creating or deleting the live target when hard-link create is unsupported', async () => {
  const target = join(dir, 'link-unsupported.json')
  vi.mocked(fsPromises.link).mockRejectedValueOnce(
    Object.assign(new Error('operation not supported'), { code: 'ENOTSUP' })
  )

  await expect(
    writeHooksJsonAsync(target, { writer: 'A' }, { expectedRaw: null })
  ).rejects.toMatchObject({ code: 'ENOTSUP' })
  expect(existsSync(target)).toBe(false)
})

it('treats post-publish .bak rotation failure as non-fatal once hooks.json is live', async () => {
  const target = join(dir, 'immutable-bak.json')
  const backup = `${target}.bak`
  writeFileSync(target, '{ "orca":"old" }\n')
  writeFileSync(backup, '{ "known":"good" }\n')
  vi.mocked(fsPromises.rename).mockImplementation(async (from, to) => {
    if (to === backup) {
      throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' })
    }
    return realFs.rename!(from, to)
  })
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    await expect(
      writeHooksJsonAsync(target, { orca: 'new' }, { expectedRaw: '{ "orca":"old" }\n' })
    ).resolves.toBeUndefined()
    expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({ orca: 'new' })
    expect(readFileSync(backup, 'utf8')).toBe('{ "known":"good" }\n')
    expect(warn).toHaveBeenCalledTimes(1)
  } finally {
    warn.mockRestore()
  }
})
