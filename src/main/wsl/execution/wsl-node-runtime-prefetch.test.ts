import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { nodeRuntimeArchiveCachePath } from '../../node-runtime/pinned-runtime-materializer'

let userDataPath: string

beforeEach(() => {
  vi.resetModules()
  userDataPath = mkdtempSync(join(tmpdir(), 'wsl-node-prefetch-'))
})

afterEach(() => {
  rmSync(userDataPath, { recursive: true, force: true })
})

async function prefetch(registered: readonly string[]) {
  // Fresh module: the prefetch runs once per process.
  const { prefetchWslNodeRuntime } = await import('./wsl-node-runtime-prefetch')
  const materialize = vi.fn(async () => 'archive')
  const registeredDistros = vi.fn(async () => registered)
  await prefetchWslNodeRuntime({ userDataPath, arch: 'x64', materialize, registeredDistros })
  return { materialize, registeredDistros }
}

it('downloads nothing on a computer with no WSL distro registered', async () => {
  const { materialize, registeredDistros } = await prefetch([])
  expect(registeredDistros).toHaveBeenCalledOnce()
  expect(materialize).not.toHaveBeenCalled()
})

it('prefetches the archive when a user distro is registered', async () => {
  const { materialize } = await prefetch(['Ubuntu'])
  expect(materialize).toHaveBeenCalledExactlyOnceWith(
    'linux-x64-glibc',
    join(userDataPath, 'orcad-artifacts'),
    {}
  )
})

it('reads neither the registry nor the network when the archive is already cached', async () => {
  const cached = nodeRuntimeArchiveCachePath(
    'linux-x64-glibc',
    join(userDataPath, 'orcad-artifacts')
  )
  mkdirSync(dirname(cached), { recursive: true })
  writeFileSync(cached, '')
  const { materialize, registeredDistros } = await prefetch(['Ubuntu'])
  expect(registeredDistros).not.toHaveBeenCalled()
  expect(materialize).not.toHaveBeenCalled()
})
