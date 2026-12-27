import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as DistroCatalog from './distro-catalog'
import { blockedWslDistroForExec } from './wsl-background-exec-gate'
import { resolveRunningWslDistros } from './wsl-running-distro-cache'

const wsl = vi.hoisted((): { listed: string[] } => ({ listed: [] }))
// Only wsl.exe is faked: the running-list cache and the gate are real.
vi.mock('./distro-catalog', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroCatalog>()),
  listRunningWslDistrosAsync: (
    options: Parameters<typeof DistroCatalog.listRunningWslDistrosAsync>[0]
  ) => resolveRunningWslDistros(async () => [...wsl.listed], options)
}))

const platform = process.platform

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'performance'] })
  Object.defineProperty(process, 'platform', { value: 'win32' })
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
  vi.useRealTimers()
})

it('refuses a later background step in a distro that stopped unnoticed since the first', async () => {
  wsl.listed = ['Ubuntu']
  expect(await blockedWslDistroForExec('Ubuntu')).toBeNull()

  wsl.listed = []
  await vi.advanceTimersByTimeAsync(1_000)
  const later = blockedWslDistroForExec('Ubuntu', { fresh: true })
  await vi.advanceTimersByTimeAsync(5_000)

  expect(await later).toEqual({ distro: 'Ubuntu', state: 'stopped' })
})
