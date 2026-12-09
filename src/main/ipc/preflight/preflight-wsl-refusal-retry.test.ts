import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const sent = vi.hoisted((): unknown[][] => [])
const windows = vi.hoisted((): { visible: boolean } => ({ visible: true }))
vi.mock('electron', () => ({
  BrowserWindow: {
    getAllWindows: () => [
      {
        isDestroyed: () => false,
        isVisible: () => windows.visible,
        isMinimized: () => false,
        webContents: { send: (...args: unknown[]) => sent.push(args) }
      }
    ]
  }
}))
const running = vi.hoisted((): { distros: string[]; probes: number } => ({
  distros: [],
  probes: 0
}))
// The real running-list cache, over a `wsl --list --running` this test answers.
vi.mock('../../wsl/discovery/distro-catalog', async () => {
  const { resolveRunningWslDistros } = await import('../../wsl/discovery/wsl-running-distro-cache')
  type ReadOptions = Parameters<typeof resolveRunningWslDistros>[1]
  return {
    listRunningWslDistrosAsync: (options: ReadOptions) =>
      resolveRunningWslDistros(() => {
        running.probes += 1
        return Promise.resolve([...running.distros])
      }, options)
  }
})
const registry = vi.hoisted((): { unregistered: Set<string> } => ({ unregistered: new Set() }))
vi.mock('../../wsl/discovery/wsl-distro-registration-check', () => ({
  isWslDistroKnownUnregistered: (distro: string) =>
    Promise.resolve(registry.unregistered.has(distro))
}))

const { broadcastWhenRefusedWslDistroRuns, PREFLIGHT_WSL_DISTRO_RUNNING_CHANNEL } =
  await import('./preflight-wsl-refusal-retry')
const { RENDERER_REASK_POLL_LIFETIME_MS, resetRendererReasksForTests } =
  await import('./wsl-renderer-reask-deferrals')
const { WslDistroStoppedError } = await import('../../wsl/filesystem/wsl-unc-access-gate')
const { awaitsWslDistroStart } = await import('../../wsl/host-lifecycle/wsl-stopped-distro-recheck')
const { disposeWslDeferredRunningRecheck, WSL_DEFERRED_RECHECK_FIRST_MS } =
  await import('../../wsl/discovery/wsl-deferred-running-recheck')

beforeEach(() => {
  // Timers and Date only: a faked performance.now() would leave the shared running-list cache dated ahead.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  sent.length = 0
  running.distros = []
  running.probes = 0
  registry.unregistered.clear()
  windows.visible = true
})

afterEach(() => {
  resetRendererReasksForTests()
  disposeWslDeferredRunningRecheck()
  vi.useRealTimers()
})

const refuse = (distro: string, stillWanted?: (distro: string) => boolean) =>
  broadcastWhenRefusedWslDistroRuns(new WslDistroStoppedError(distro), {
    key: 'fs-read',
    stillWanted
  })

it('tells renderers a refusing distro runs once it is started outside Orca, with no Orca act', async () => {
  await refuse('orca-qa-f4')
  // App focus also re-reads the running list while a renderer waits.
  expect(awaitsWslDistroStart()).toBe(true)
  // Started from another app: nothing in Orca touched it.
  running.distros = ['orca-qa-f4']

  await vi.advanceTimersByTimeAsync(WSL_DEFERRED_RECHECK_FIRST_MS)

  expect(sent).toEqual([[PREFLIGHT_WSL_DISTRO_RUNNING_CHANNEL, 'orca-qa-f4']])
  expect(awaitsWslDistroStart()).toBe(false)
})

it('waits for nothing when the refusing distro is no longer registered', async () => {
  registry.unregistered.add('orca-qa-gone')
  await refuse('orca-qa-gone')
  expect(awaitsWslDistroStart()).toBe(false)
  await vi.advanceTimersByTimeAsync(WSL_DEFERRED_RECHECK_FIRST_MS * 4)
  expect(running.probes).toBe(0)
})

it('drops the wait once the distro is unregistered or its last project removed', async () => {
  const projects = { remaining: true }
  await refuse('orca-qa-f5')
  await refuse('orca-qa-f6', () => projects.remaining)
  registry.unregistered.add('orca-qa-f5')
  projects.remaining = false

  await vi.advanceTimersByTimeAsync(WSL_DEFERRED_RECHECK_FIRST_MS)

  expect(awaitsWslDistroStart()).toBe(false)
  expect(running.probes).toBe(0)
})

it('stops polling after the lifetime but keeps the wait for window focus', async () => {
  await refuse('orca-qa-f7')
  await vi.advanceTimersByTimeAsync(RENDERER_REASK_POLL_LIFETIME_MS)
  const probesAtLifetime = running.probes
  expect(probesAtLifetime).toBeGreaterThan(0)

  await vi.advanceTimersByTimeAsync(RENDERER_REASK_POLL_LIFETIME_MS)

  expect(running.probes).toBe(probesAtLifetime)
  expect(awaitsWslDistroStart()).toBe(true)
})

it('does not list while no window is visible', async () => {
  windows.visible = false
  await refuse('orca-qa-f8')
  await vi.advanceTimersByTimeAsync(WSL_DEFERRED_RECHECK_FIRST_MS * 4)
  expect(running.probes).toBe(0)
})
