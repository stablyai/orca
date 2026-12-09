import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const sent = vi.hoisted((): unknown[][] => [])
const windows = vi.hoisted((): { visible: boolean; shown: boolean } => ({
  visible: true,
  shown: true
}))
const helpers = vi.hoisted((): { visibleOnlyHelper: boolean } => ({ visibleOnlyHelper: false }))
vi.mock('../../browser/hidden-helper-window', () => ({
  isHiddenHelperContents: () => helpers.visibleOnlyHelper
}))
vi.mock('../../window/visibility/main-window-visibility', () => ({
  hasMainWindowBeenShown: () => windows.shown
}))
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
const registry = vi.hoisted((): { unregistered: Set<string>; reads: number } => ({
  unregistered: new Set(),
  reads: 0
}))
vi.mock('../../wsl/discovery/wsl-distro-registration-check', () => ({
  isWslDistroKnownUnregistered: (distro: string) => {
    registry.reads += 1
    return Promise.resolve(registry.unregistered.has(distro))
  }
}))

const { broadcastWhenRefusedWslDistroRuns, PREFLIGHT_WSL_DISTRO_RUNNING_CHANNEL } =
  await import('./preflight-wsl-refusal-retry')
const { RENDERER_REASK_POLL_LIFETIME_MS, resetRendererReasksForTests } =
  await import('./wsl-renderer-reask-deferrals')
const { WslDistroStoppedError } = await import('../../wsl/filesystem/wsl-unc-access-gate')
const { readConfirmedRunningWslDistros } =
  await import('../../wsl/discovery/wsl-background-distro-gate')
const { createWslFocusRecheckDue, createWslStoppedDistroRecheck } =
  await import('../../wsl/host-lifecycle/wsl-stopped-distro-recheck')

// The focus hook, on a clock this test moves; it starts two minutes past any earlier test's list.
function focusHook(): { focus: () => Promise<boolean>; clock: { offset: number } } {
  const clock = { offset: 120_000 }
  const now = () => performance.now() + clock.offset
  const recheck = createWslStoppedDistroRecheck(now)
  const due = createWslFocusRecheckDue(now)
  return { focus: () => recheck(due()), clock }
}
const {
  disposeWslDeferredRunningRecheck,
  WSL_DEFERRED_RECHECK_FIRST_MS,
  WSL_DEFERRED_RECHECK_MAX_MS
} = await import('../../wsl/discovery/wsl-deferred-running-recheck')

beforeEach(() => {
  // Timers and Date only: a faked performance.now() would leave the shared running-list cache dated ahead.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  sent.length = 0
  running.distros = []
  running.probes = 0
  registry.unregistered.clear()
  registry.reads = 0
  windows.visible = true
  windows.shown = true
  helpers.visibleOnlyHelper = false
})

afterEach(() => {
  resetRendererReasksForTests()
  disposeWslDeferredRunningRecheck()
  vi.useRealTimers()
})

const refuse = (distro: string, inUse?: () => ReadonlySet<string>) =>
  broadcastWhenRefusedWslDistroRuns(new WslDistroStoppedError(distro), { key: 'fs-read', inUse })

it('tells renderers a refusing distro runs once it is started outside Orca, with no Orca act', async () => {
  await refuse('orca-qa-f4')
  // Started from another app: nothing in Orca touched it.
  running.distros = ['orca-qa-f4']

  await vi.advanceTimersByTimeAsync(WSL_DEFERRED_RECHECK_FIRST_MS)

  expect(sent).toEqual([[PREFLIGHT_WSL_DISTRO_RUNNING_CHANNEL, 'orca-qa-f4']])
})

it('waits for nothing when the refusing distro is no longer registered', async () => {
  registry.unregistered.add('orca-qa-gone')
  await refuse('orca-qa-gone')
  await vi.advanceTimersByTimeAsync(WSL_DEFERRED_RECHECK_FIRST_MS * 4)
  expect(running.probes).toBe(0)
})

it('drops the wait once the distro is unregistered or its last project removed', async () => {
  const projects = { remaining: true }
  await refuse('orca-qa-f5')
  await refuse('orca-qa-f6', () => new Set(projects.remaining ? ['orca-qa-f6'] : []))
  registry.unregistered.add('orca-qa-f5')
  projects.remaining = false

  await vi.advanceTimersByTimeAsync(WSL_DEFERRED_RECHECK_FIRST_MS)
  // Dropped, not drained: a later start sends nothing.
  running.distros = ['orca-qa-f5', 'orca-qa-f6']
  await readConfirmedRunningWslDistros({ startedAfter: performance.now() })
  await vi.advanceTimersByTimeAsync(0)

  expect(running.probes).toBe(1)
  expect(sent).toEqual([])
})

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

it('does not list while no window is visible', async () => {
  windows.visible = false
  await refuse('orca-qa-f8')
  await vi.advanceTimersByTimeAsync(WSL_DEFERRED_RECHECK_FIRST_MS * 4)
  expect(running.probes).toBe(0)
})

it('keeps the age and backoff of a wait its reader refuses again every minute', async () => {
  // Git status's safety poll refuses once a minute while the distro stays stopped.
  const probesAt: number[] = []
  const minutes = 60
  for (let minute = 0; minute < minutes; minute++) {
    await refuse('orca-qa-f9')
    const before = running.probes
    await vi.advanceTimersByTimeAsync(60_000)
    for (let i = before; i < running.probes; i++) {
      probesAt.push(minute)
    }
  }
  // Backed off to one listing per 2 minutes, and none past the 30-minute lifetime.
  expect(probesAt.length).toBeLessThanOrEqual(18)
  expect(probesAt.filter((minute) => minute >= 30)).toEqual([])
})

it('sends one running signal per distro, however many readers waited on it', async () => {
  await refuse('orca-qa-f10')
  await broadcastWhenRefusedWslDistroRuns(new WslDistroStoppedError('orca-qa-f10'), {
    key: 'git-status'
  })
  running.distros = ['orca-qa-f10']
  await vi.advanceTimersByTimeAsync(WSL_DEFERRED_RECHECK_FIRST_MS)
  expect(sent).toEqual([[PREFLIGHT_WSL_DISTRO_RUNNING_CHANNEL, 'orca-qa-f10']])
})

it('reads the registry once for a wait, not again for each repeat refusal', async () => {
  // A hidden window: the poll neither lists nor prunes, so only refusals could read the registry.
  windows.visible = false
  for (let minute = 0; minute < 12; minute++) {
    await refuse('orca-qa-f11')
    await vi.advanceTimersByTimeAsync(60_000)
  }
  expect(registry.reads).toBe(1)
})

// QA's 12 minutes: s2a stopped, its workspace open, one refusal a minute from its readers in turn.
async function refuseEveryMinuteFor12Minutes(): Promise<{ gateLists: number; pollLists: number }> {
  const readers = ['git-status', 'fs-read', 'preflight-refused']
  let gateLists = 0
  for (let minute = 0; minute < 12; minute++) {
    // The gate's own list for this refusal (its lease long expired a minute on).
    const before = running.probes
    await readConfirmedRunningWslDistros({ startedAfter: performance.now() })
    gateLists += running.probes - before
    await broadcastWhenRefusedWslDistroRuns(new WslDistroStoppedError('orca-qa-s2a'), {
      key: readers[minute % readers.length]
    })
    await vi.advanceTimersByTimeAsync(60_000)
  }
  return { gateLists, pollLists: running.probes - gateLists }
}

it('lists only for the refusals themselves while the window is hidden', async () => {
  windows.visible = false
  expect(await refuseEveryMinuteFor12Minutes()).toEqual({ gateLists: 12, pollLists: 0 })
  expect(registry.reads).toBe(3)
})

it('polls at most once per backoff step while readers of one distro refuse in turn', async () => {
  // Steps at 30 s, 90 s, then every 120 s: 30, 90, 210, 330, 450, 570, 690.
  expect((await refuseEveryMinuteFor12Minutes()).pollLists).toBeLessThanOrEqual(7)
})

it('never polls for a launch whose window was never shown, though Windows calls it visible', async () => {
  // A background launch: created, never shown; Electron can still report it visible.
  windows.shown = false
  expect((await refuseEveryMinuteFor12Minutes()).pollLists).toBe(0)
})

it('never polls when the only visible window is a hidden helper (a page Orca loads for itself)', async () => {
  helpers.visibleOnlyHelper = true
  expect((await refuseEveryMinuteFor12Minutes()).pollLists).toBe(0)
})

it('checks a distro promptly when it stops again after its wait drained', async () => {
  await refuse('orca-qa-f12')
  // Another distro keeps the poll running, backed off to its cap.
  await refuse('orca-qa-f13')
  await vi.advanceTimersByTimeAsync(WSL_DEFERRED_RECHECK_FIRST_MS * 7)
  // f12 starts; the next list drains its wait.
  running.distros = ['orca-qa-f12']
  await vi.advanceTimersByTimeAsync(WSL_DEFERRED_RECHECK_MAX_MS)
  expect(sent).toEqual([[PREFLIGHT_WSL_DISTRO_RUNNING_CHANNEL, 'orca-qa-f12']])
  // It stops and is refused again: its first recheck is the first interval away, not the cap.
  running.distros = []
  await refuse('orca-qa-f12')
  const before = running.probes
  await vi.advanceTimersByTimeAsync(WSL_DEFERRED_RECHECK_FIRST_MS)
  expect(running.probes).toBe(before + 1)
})
