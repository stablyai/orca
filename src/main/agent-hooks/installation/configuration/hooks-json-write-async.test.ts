import {
  chmodSync,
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
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const realFs: {
  mkdir: typeof fsPromises.mkdir | null
  writeFile: typeof fsPromises.writeFile | null
  rename: typeof fsPromises.rename | null
  stat: typeof fsPromises.stat | null
  link: typeof fsPromises.link | null
} = vi.hoisted(() => ({ mkdir: null, writeFile: null, rename: null, stat: null, link: null }))
const trackMock = vi.hoisted(() => vi.fn())

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof fsPromises>()
  realFs.mkdir = fs.mkdir
  realFs.writeFile = fs.writeFile
  realFs.rename = fs.rename
  realFs.stat = fs.stat
  realFs.link = fs.link
  return {
    ...fs,
    mkdir: vi.fn(fs.mkdir),
    writeFile: vi.fn(fs.writeFile),
    rename: vi.fn(fs.rename),
    stat: vi.fn(fs.stat),
    link: vi.fn(fs.link)
  }
})

vi.mock('../../../telemetry/client', () => ({
  track: trackMock
}))

import { recordManagedHookInstallFailure } from '../install-telemetry'
import { writeHooksJsonAsync } from './hooks-json-write-async'

let dir: string
const platform = process.platform

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'hooks-json-async-'))
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { configurable: true, value: platform })
  vi.mocked(fsPromises.mkdir).mockImplementation(realFs.mkdir!)
  vi.mocked(fsPromises.writeFile).mockImplementation(realFs.writeFile!)
  vi.mocked(fsPromises.rename).mockImplementation(realFs.rename!)
  vi.mocked(fsPromises.stat).mockImplementation(realFs.stat!)
  vi.mocked(fsPromises.link).mockImplementation(realFs.link!)
  trackMock.mockReset()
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
      expect(String(rejected[0].reason)).toContain('changed while Orca was updating it')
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
      expect(String(rejected[0].reason)).toContain('changed while Orca was updating it')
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

it('tags folder, temp, backup, and replace refusals for install failure telemetry without altering errors', async () => {
  const cases = [
    {
      step: 'folder',
      code: 'EPERM',
      run: async () => {
        const target = join(dir, 'step-folder', 'hooks.json')
        const thrown = Object.assign(new Error('mkdir refused'), {
          code: 'EPERM',
          path: dirname(target)
        })
        const expectedMessage = thrown.message
        vi.mocked(fsPromises.mkdir).mockRejectedValueOnce(thrown)
        return {
          thrown,
          expectedMessage,
          expectedPath: dirname(target),
          promise: writeHooksJsonAsync(target, { a: 1 }, { expectedRaw: null })
        }
      }
    },
    {
      step: 'temp',
      code: 'EPERM',
      run: async () => {
        const target = join(dir, 'step-temp', 'hooks.json')
        const thrown = Object.assign(new Error('temp write refused'), { code: 'EPERM' })
        const expectedMessage = thrown.message
        vi.mocked(fsPromises.writeFile).mockRejectedValueOnce(thrown)
        return {
          thrown,
          expectedMessage,
          expectedPath: target,
          promise: writeHooksJsonAsync(target, { a: 1 }, { expectedRaw: null })
        }
      }
    },
    {
      step: 'backup',
      code: 'EACCES',
      run: async () => {
        const target = join(dir, 'step-backup', 'hooks.json')
        mkdirSync(dirname(target), { recursive: true })
        writeFileSync(target, '{"a":0}\n')
        const thrown = Object.assign(new Error('backup write refused'), { code: 'EACCES' })
        const expectedMessage = thrown.message
        vi.mocked(fsPromises.writeFile).mockImplementation(async (file, data, options) => {
          if (typeof file === 'string' && file.includes('.bak.')) {
            throw thrown
          }
          return realFs.writeFile!(file, data, options)
        })
        return {
          thrown,
          expectedMessage,
          expectedPath: target,
          promise: writeHooksJsonAsync(target, { a: 1 }, { expectedRaw: '{"a":0}\n' })
        }
      }
    },
    {
      step: 'replace',
      code: 'EBUSY',
      run: async () => {
        const target = join(dir, 'step-replace-rename', 'hooks.json')
        mkdirSync(dirname(target), { recursive: true })
        writeFileSync(target, '{"a":0}\n')
        const thrown = Object.assign(new Error('rename refused'), { code: 'EBUSY' })
        const expectedMessage = thrown.message
        vi.mocked(fsPromises.rename).mockImplementation(async (from, to) => {
          if (to === target) {
            throw thrown
          }
          return realFs.rename!(from, to)
        })
        return {
          thrown,
          expectedMessage,
          expectedPath: target,
          promise: writeHooksJsonAsync(target, { a: 1 }, { expectedRaw: '{"a":0}\n' })
        }
      }
    },
    {
      step: 'replace',
      code: 'EPERM',
      run: async () => {
        const target = join(dir, 'step-replace-link', 'hooks.json')
        const thrown = Object.assign(new Error('link refused'), { code: 'EPERM' })
        const expectedMessage = thrown.message
        vi.mocked(fsPromises.link).mockRejectedValueOnce(thrown)
        return {
          thrown,
          expectedMessage,
          expectedPath: target,
          promise: writeHooksJsonAsync(target, { a: 1 }, { expectedRaw: null })
        }
      }
    }
  ] as const

  for (const { step, code, run } of cases) {
    vi.mocked(fsPromises.mkdir).mockImplementation(realFs.mkdir!)
    vi.mocked(fsPromises.writeFile).mockImplementation(realFs.writeFile!)
    vi.mocked(fsPromises.rename).mockImplementation(realFs.rename!)
    vi.mocked(fsPromises.link).mockImplementation(realFs.link!)
    trackMock.mockClear()

    const { thrown, expectedMessage, expectedPath, promise } = await run()
    let caught: unknown
    try {
      await promise
    } catch (error) {
      caught = error
    }

    expect(caught).toBe(thrown)
    expect(caught).toBeInstanceOf(Error)
    expect(caught).toMatchObject({
      message: expectedMessage,
      code,
      path: expectedPath
    })

    recordManagedHookInstallFailure('antigravity', caught)
    expect(trackMock).toHaveBeenCalledWith('agent_hook_install_failed', {
      agent: 'antigravity',
      error_message: code,
      step
    })
  }
})
