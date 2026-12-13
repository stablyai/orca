// A WSL watcher that died with its distro retries only once the distro runs: a list still naming a
// distro `wsl --terminate` is stopping must not send the retry's stat and watcher spawn into it.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as DistroCatalog from '../../../wsl/discovery/distro-catalog'
import type { WaitForLocalWatcherRetry } from './filesystem-watcher-local-capacity'
import type { LocalWatcherInstallToken } from './filesystem-watcher-lifecycle-state'

const fake = vi.hoisted(() => {
  const listed: string[] = []
  return {
    listed,
    stat: vi.fn(async () => ({ isDirectory: () => true })),
    createWslWatcher: vi.fn()
  }
})

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))
vi.mock('node:fs/promises', () => ({ stat: fake.stat }))
vi.mock('./filesystem-watcher-wsl', () => ({ createWslWatcher: fake.createWslWatcher }))
// Only wsl.exe is faked: the running-list cache, its anchors and the gate's notes are real.
vi.mock('../../../wsl/discovery/distro-catalog', async (importOriginal) => {
  const { resolveRunningWslDistros } =
    await import('../../../wsl/discovery/wsl-running-distro-cache')
  return {
    ...(await importOriginal<typeof DistroCatalog>()),
    listRunningWslDistrosAsync: (
      options: Parameters<typeof DistroCatalog.listRunningWslDistrosAsync>[0]
    ) => resolveRunningWslDistros(async () => [...fake.listed], options)
  }
})

import { installLocalWatcher } from './filesystem-watcher-local-install'
import { resolveRunningWslDistros } from '../../../wsl/discovery/wsl-running-distro-cache'

const platform = process.platform
const DISTRO = 'Watched'
const ROOT = `\\\\wsl.localhost\\${DISTRO}\\home\\me\\repo`

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'performance'] })
  Object.defineProperty(process, 'platform', { value: 'win32' })
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
  vi.useRealTimers()
})

const sender = {
  id: 1,
  isDestroyed: () => false,
  send: vi.fn(),
  on: vi.fn(),
  once: vi.fn(),
  removeListener: vi.fn()
}
const token = (): LocalWatcherInstallToken => ({
  cancelled: false,
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the install reads only these sender methods.
  listeners: new Map([[1, sender as unknown as Electron.WebContents]]),
  abortController: new AbortController()
})

it('neither stats nor spawns into a distro still listed inside the stop confirm window', async () => {
  fake.listed = [DISTRO]
  let onUnexpectedStop: ((root: unknown, distro: string) => void) | undefined
  fake.createWslWatcher.mockImplementation(async (_key, _path, deps) => {
    onUnexpectedStop = deps.onUnexpectedStop
    return { listeners: new Map() }
  })
  const waits: WaitForLocalWatcherRetry[] = []
  const scheduleRetry = (_listeners: unknown, wait?: WaitForLocalWatcherRetry): void => {
    if (wait) {
      waits.push(wait)
    }
  }
  const installed = installLocalWatcher(ROOT, ROOT, ROOT, token(), scheduleRetry)
  await vi.advanceTimersByTimeAsync(0)
  expect(await installed).toBe('installed')
  fake.stat.mockClear()
  fake.createWslWatcher.mockClear()

  // `wsl -t` kills the watcher; its retry waits for the distro to run.
  onUnexpectedStop?.({ listeners: new Map() }, DISTRO)
  const retry = vi.fn(async () => {
    await installLocalWatcher(ROOT, ROOT, ROOT, token(), scheduleRetry)
  })
  waits[0](retry, { rootKey: ROOT, run: () => {} })

  // A list at 2 s still names the stopping distro; the terminate ends at 3 s.
  await vi.advanceTimersByTimeAsync(2_000)
  await resolveRunningWslDistros(async () => [DISTRO])
  await vi.advanceTimersByTimeAsync(1_000)
  fake.listed = []
  await vi.advanceTimersByTimeAsync(10_000)

  expect(retry).not.toHaveBeenCalled()
  expect(fake.stat).not.toHaveBeenCalled()
  expect(fake.createWslWatcher).not.toHaveBeenCalled()
})
