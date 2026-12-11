// @orca-isolated-worker -- the running-list cache and the shared focus throttle have no test reset.
import { afterEach, expect, it, vi } from 'vitest'

const { app } = vi.hoisted(() => {
  const listeners: (() => void)[] = []
  return {
    app: {
      on: (_event: string, listener: () => void) => listeners.push(listener),
      focus: () => listeners.forEach((listener) => listener())
    }
  }
})
vi.mock('electron', () => ({ app, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('../../startup/main-window/first-window-deferral', () => ({
  runAfterFirstWindowShown: vi.fn()
}))
vi.mock('../../wsl/host-lifecycle/wsl-host-e2e-fake-connector', () => ({
  readFakeWslHostsConfig: () => null
}))
const running = vi.hoisted((): { probes: number } => ({ probes: 0 }))
// The real running-list cache, over a `wsl --list --running` this test counts.
vi.mock('../../wsl/discovery/distro-catalog', async () => {
  const { resolveRunningWslDistros } = await import('../../wsl/discovery/wsl-running-distro-cache')
  type ReadOptions = Parameters<typeof resolveRunningWslDistros>[1]
  return {
    listRunningWslDistrosAsync: (options: ReadOptions) =>
      resolveRunningWslDistros(() => {
        running.probes += 1
        return Promise.resolve([])
      }, options)
  }
})
vi.mock('../../wsl/discovery/wsl-distro-registration-check', () => ({
  isWslDistroKnownUnregistered: () => Promise.resolve(false)
}))

const { startWslHostServiceThenLaunchConnect } = await import('./wsl-host-launch-wiring')
const { broadcastWhenWslDistroRunning, resetRendererReasksForTests } =
  await import('../preflight/wsl-renderer-reask-deferrals')
const { disposeWslDeferredRunningRecheck } =
  await import('../../wsl/discovery/wsl-deferred-running-recheck')
const { hasWslDistroWorkDeferred } = await import('../../wsl/discovery/wsl-background-distro-gate')
type WslHostService = Parameters<typeof startWslHostServiceThenLaunchConnect>[0]

afterEach(() => {
  resetRendererReasksForTests()
  disposeWslDeferredRunningRecheck()
})

it('prunes read waits on the real focus hook: none for an unused distro, one for a kept one', async () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the wiring calls only start().
  startWslHostServiceThenLaunchConnect({ start: async () => {} } as unknown as WslHostService)
  // No project uses this distro any more: the prune drops it before any list.
  broadcastWhenWslDistroRunning('orca-qa-unused', 'fs-read', { inUse: () => new Set() })
  app.focus()
  await vi.waitFor(() => expect(hasWslDistroWorkDeferred(['renderer-reask:'])).toBe(false))
  expect(running.probes).toBe(0)

  broadcastWhenWslDistroRunning('orca-qa-kept', 'fs-read', {
    inUse: () => new Set(['orca-qa-kept'])
  })
  app.focus()
  await vi.waitFor(() => expect(running.probes).toBe(1))
})
