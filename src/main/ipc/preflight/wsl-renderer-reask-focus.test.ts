import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const sent = vi.hoisted((): unknown[][] => [])
vi.mock('../../browser/hidden-helper-window', () => ({ isHiddenHelperContents: () => false }))
vi.mock('../../window/visibility/main-window-visibility', () => ({
  hasMainWindowBeenShown: () => true,
  isMainWindowVisible: () => true
}))
vi.mock('electron', () => ({
  app: {},
  BaseWindow: {},
  BrowserWindow: {
    getAllWindows: () => [
      {
        isDestroyed: () => false,
        isVisible: () => true,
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
const unregistered = vi.hoisted((): Set<string> => new Set())
vi.mock('../../wsl/discovery/wsl-distro-registration-check', () => ({
  isWslDistroKnownUnregistered: (distro: string) => Promise.resolve(unregistered.has(distro))
}))

await import('../../window/app-window-routing')
const { broadcastWhenRefusedWslDistroRuns, PREFLIGHT_WSL_DISTRO_RUNNING_CHANNEL } =
  await import('./preflight-wsl-refusal-retry')
const { pruneUnwantedReasks, RENDERER_REASK_POLL_LIFETIME_MS, resetRendererReasksForTests } =
  await import('./wsl-renderer-reask-deferrals')
const { WslDistroStoppedError } = await import('../../wsl/filesystem/wsl-unc-access-gate')
const { readConfirmedRunningWslDistros } =
  await import('../../wsl/discovery/wsl-background-distro-gate')
const { createWslFocusRecheck, createWslStoppedDistroRecheck } =
  await import('../../wsl/host-lifecycle/wsl-stopped-distro-recheck')
const { disposeWslDeferredRunningRecheck } =
  await import('../../wsl/discovery/wsl-deferred-running-recheck')

beforeEach(() => {
  // Timers and Date only: a faked performance.now() would leave the shared running-list cache dated ahead.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  sent.length = 0
  running.distros = []
  running.probes = 0
  unregistered.clear()
})

afterEach(() => {
  resetRendererReasksForTests()
  disposeWslDeferredRunningRecheck()
  vi.useRealTimers()
})

const refuse = (distro: string, inUse?: () => ReadonlySet<string>) =>
  broadcastWhenRefusedWslDistroRuns(new WslDistroStoppedError(distro), { key: 'fs-read', inUse })

// The focus hook, on a clock this test moves; it starts two minutes past any earlier test's list.
function focusHook(recheck?: (due: boolean) => Promise<boolean>) {
  const clock = { offset: 120_000 }
  const now = () => performance.now() + clock.offset
  const focus = createWslFocusRecheck(recheck ?? createWslStoppedDistroRecheck(now), {
    now,
    pruneReadWaits: pruneUnwantedReasks
  })
  return { focus, clock }
}

it('lists at most once for 20 window focuses in a minute while a read waits', async () => {
  const { focus, clock } = focusHook()
  // Nothing waiting: focus lists nothing.
  await focus()
  expect(running.probes).toBe(0)
  await refuse('orca-qa-f7')
  for (let i = 0; i < 20; i++) {
    await focus()
    clock.offset += 2_900
  }
  expect(running.probes).toBe(1)
  // A minute on, the next focus may list again.
  clock.offset += 2_000
  await focus()
  expect(running.probes).toBe(2)
})

it("takes no focus list within a minute of any reader's list", async () => {
  const { focus, clock } = focusHook()
  await refuse('orca-qa-f7c')
  await readConfirmedRunningWslDistros({ startedAfter: performance.now() })
  clock.offset = 59_000
  await focus()
  expect(running.probes).toBe(1)
})

it('drains an expired wait on the first focus after an outside start', async () => {
  const { focus, clock } = focusHook()
  await refuse('orca-qa-f7b')
  await vi.advanceTimersByTimeAsync(RENDERER_REASK_POLL_LIFETIME_MS)
  // Past its lifetime, hidden or not, the poll has stopped: only focus lists for it now.
  const probesAtLifetime = running.probes
  await vi.advanceTimersByTimeAsync(RENDERER_REASK_POLL_LIFETIME_MS)
  expect(running.probes).toBe(probesAtLifetime)

  running.distros = ['orca-qa-f7b']
  clock.offset += RENDERER_REASK_POLL_LIFETIME_MS * 2
  await focus()
  await vi.advanceTimersByTimeAsync(0)

  expect(sent).toEqual([[PREFLIGHT_WSL_DISTRO_RUNNING_CHANNEL, 'orca-qa-f7b']])
})

it('takes no focus list for an expired wait whose distro is unused or unregistered', async () => {
  const { focus, clock } = focusHook()
  const projects = { remaining: true }
  await refuse('orca-qa-f7d', () => new Set(projects.remaining ? ['orca-qa-f7d'] : []))
  await refuse('orca-qa-f7e')
  await vi.advanceTimersByTimeAsync(RENDERER_REASK_POLL_LIFETIME_MS * 2)
  // Both expired; then the project is removed and the other distro unregistered.
  projects.remaining = false
  unregistered.add('orca-qa-f7e')
  const before = running.probes

  for (let minute = 0; minute < 5; minute++) {
    clock.offset += 61_000
    await focus()
  }

  expect(running.probes).toBe(before)
})

it('keeps the focus minute free when the shared throttle skipped the list', async () => {
  // The 5 s throttle shared with a user's call turns the first focus list away.
  const recheck = vi.fn(async (_due: boolean) => recheck.mock.calls.length > 1)
  const { focus, clock } = focusHook(recheck)
  await refuse('orca-qa-f7f')
  await focus()
  clock.offset += 6_000
  await focus()
  expect(recheck.mock.results.length).toBe(2)
  // That second list was taken, so the minute is spent now.
  clock.offset += 6_000
  await focus()
  expect(recheck).toHaveBeenCalledTimes(2)
})
