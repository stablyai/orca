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

function install(signal = new AbortController().signal, archive = bytes) {
  return installRuntimeRelease({
    agent: 'server-agent',
    runtime: { label: 'Server' },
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
