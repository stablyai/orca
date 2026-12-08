import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const sent = vi.hoisted((): unknown[][] => [])
vi.mock('electron', () => ({
  BrowserWindow: {
    getAllWindows: () => [
      { isDestroyed: () => false, webContents: { send: (...args: unknown[]) => sent.push(args) } }
    ]
  }
}))
const running = vi.hoisted((): { distros: string[] } => ({ distros: [] }))
// The real running-list cache, over a `wsl --list --running` this test answers.
vi.mock('../../wsl/discovery/distro-catalog', async () => {
  const { resolveRunningWslDistros } = await import('../../wsl/discovery/wsl-running-distro-cache')
  type ReadOptions = Parameters<typeof resolveRunningWslDistros>[1]
  return {
    listRunningWslDistrosAsync: (options: ReadOptions) =>
      resolveRunningWslDistros(() => Promise.resolve([...running.distros]), options)
  }
})

const { broadcastWhenRefusedWslDistroRuns, PREFLIGHT_WSL_DISTRO_RUNNING_CHANNEL } =
  await import('./preflight-wsl-refusal-retry')
const { WslDistroStoppedError } = await import('../../wsl/filesystem/wsl-unc-access-gate')
const { awaitsWslDistroStart } = await import('../../wsl/host-lifecycle/wsl-stopped-distro-recheck')
const { disposeWslDeferredRunningRecheck, WSL_DEFERRED_RECHECK_FIRST_MS } =
  await import('../../wsl/discovery/wsl-deferred-running-recheck')

beforeEach(() => {
  // Timers only: a faked performance.now() would leave the shared running-list cache dated ahead.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})

afterEach(() => {
  disposeWslDeferredRunningRecheck()
  vi.useRealTimers()
})

it('tells renderers a refusing distro runs once it is started outside Orca, with no Orca act', async () => {
  broadcastWhenRefusedWslDistroRuns(new WslDistroStoppedError('orca-qa-f4'))
  // App focus also re-reads the running list while a renderer waits.
  expect(awaitsWslDistroStart()).toBe(true)
  // Started from another app: nothing in Orca touched it.
  running.distros = ['orca-qa-f4']

  await vi.advanceTimersByTimeAsync(WSL_DEFERRED_RECHECK_FIRST_MS)

  expect(sent).toEqual([[PREFLIGHT_WSL_DISTRO_RUNNING_CHANNEL, 'orca-qa-f4']])
  expect(awaitsWslDistroStart()).toBe(false)
})
