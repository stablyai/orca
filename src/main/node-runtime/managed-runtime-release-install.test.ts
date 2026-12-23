import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as FsPromises from 'node:fs/promises'
import type { ManagedRuntimePin } from './managed-runtime-release'

// Endpoint security briefly locks a release Orca just ran, so publishing it is refused at first.
const locked = vi.hoisted(() => ({
  renames: 0,
  onRefused: () => {},
  onMovedPrevious: () => {},
  backoff: async (_signal?: AbortSignal) => {}
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    rename: async (from: string, to: string) => {
      if (basename(from) === 'release' && locked.renames > 0) {
        locked.renames -= 1
        locked.onRefused()
        throw Object.assign(new Error(`EPERM: operation not permitted, rename '${from}'`), {
          code: 'EPERM'
        })
      }
      await actual.rename(from, to)
      if (basename(to) === 'damaged') {
        locked.onMovedPrevious()
      }
    }
  }
})

vi.mock('node:timers/promises', () => ({
  setTimeout: (_ms: number, _value: unknown, options?: { signal?: AbortSignal }) =>
    locked.backoff(options?.signal)
}))

const { installRuntimeRelease } = await import('./managed-runtime-release-install')
const { resolveInstalledRuntimeRelease } = await import('./managed-runtime-release')

const bytes = Buffer.from('server 1.5.2')
function pinFor(archive: Buffer): ManagedRuntimePin {
  const sha256 = createHash('sha256').update(archive).digest('hex')
  return {
    version: '1.5.2',
    url: 'https://downloads.invalid/server-1.5.2',
    archiveSha256: sha256,
    archiveBytes: archive.length,
    format: 'file',
    members: [{ path: 'server', sha256, bytes: archive.length }]
  }
}
const pin = pinFor(bytes)

const platform = process.platform
let root: string
const commit = vi.fn()
beforeEach(async () => {
  locked.renames = 0
  locked.onRefused = () => {}
  locked.onMovedPrevious = () => {}
  locked.backoff = async () => {}
  commit.mockReset()
  root = await mkdtemp(join(tmpdir(), 'orca-runtime-publish-'))
})
afterEach(async () => {
  Object.defineProperty(process, 'platform', { value: platform })
  await rm(root, { recursive: true, force: true })
})

function install(
  signal = new AbortController().signal,
  archive = bytes,
  replacing?: (swap: () => Promise<void>) => Promise<void>,
  retained?: () => string | null
) {
  return installRuntimeRelease({
    agent: 'server-agent',
    runtime: { label: 'Server', replacing, retained },
    root,
    pin: pinFor(archive),
    fetcher: async () => new Response(new Uint8Array(archive)),
    signal,
    publish: () => {},
    commit
  })
}

it('keeps a release installed if cancelled after moving the copy being replaced', async () => {
  await install()
  const controller = new AbortController()
  locked.onMovedPrevious = () => controller.abort()

  await install(controller.signal, Buffer.from('republished server'))

  expect(controller.signal.aborted).toBe(true)
  expect(await readFile(join(root, '1.5.2', 'server'), 'utf8')).toBe('republished server')
  expect(await readdir(root)).toEqual(['1.5.2'])
})

it('swaps a same-version or saved copy only inside the runtime fence, and a new one without it', async () => {
  const served = () => readFile(join(root, '1.5.2', 'server'), 'utf8').catch(() => 'missing')
  const fenced: string[] = []
  const replacing = async (swap: () => Promise<void>) => {
    fenced.push(await served())
    await swap()
    fenced.push(await served())
  }
  await install(undefined, bytes, replacing)
  await install(undefined, Buffer.from('republished server'), replacing)
  // A saved row still names the version, so restoring its missing folder is a replacement too.
  await rm(join(root, '1.5.2'), { recursive: true })
  await install(undefined, bytes, replacing, () => '1.5.2')

  expect(fenced).toEqual(['server 1.5.2', 'republished server', 'missing', 'server 1.5.2'])
})

it('publishes on Windows once a scanner releases the just-run copy', async () => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  locked.renames = 10
  await install()
  expect(resolveInstalledRuntimeRelease(root, pin).release?.current).toBe(true)
  expect(await readdir(root)).toEqual(['1.5.2'])
})

it('still fails on Windows when the copy stays locked', async () => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  locked.renames = Infinity
  await expect(install()).rejects.toMatchObject({ code: 'EPERM' })
  expect(await readdir(root)).toEqual([])
})

it('stops retrying and does not commit once the install is cancelled', async () => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  const controller = new AbortController()
  locked.renames = 10
  locked.onRefused = () => controller.abort()
  await expect(install(controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
  expect(locked.renames).toBe(9)
  expect(commit).not.toHaveBeenCalled()
  expect(await readdir(root)).toEqual([])
})

it('cancels during the backoff wait without waiting it out', async () => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  const controller = new AbortController()
  locked.renames = 10
  locked.backoff = (signal) =>
    new Promise((_resolve, reject) => {
      signal?.addEventListener('abort', () => reject(signal.reason))
      controller.abort()
    })
  await expect(install(controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
  expect(locked.renames).toBe(9)
  expect(commit).not.toHaveBeenCalled()
  expect(await readdir(root)).toEqual([])
})

it('does not retry a refused publication off Windows', async () => {
  Object.defineProperty(process, 'platform', { value: 'linux' })
  locked.renames = 1
  await expect(install()).rejects.toMatchObject({ code: 'EPERM' })
  expect(await readdir(root)).toEqual([])
})
