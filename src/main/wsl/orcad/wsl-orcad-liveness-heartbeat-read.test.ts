// Only a routine heartbeat may take recent proof the distro runs; an exit or re-verify must list afresh.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { UNVERIFIABLE_ORCAD_TERMINAL_CENSUS } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import type * as DistroCatalog from '../discovery/distro-catalog'
import { resolveRunningWslDistros } from '../discovery/wsl-running-distro-cache'
import { WSL_UNC_RUNNING_LEASE_MS } from '../filesystem/wsl-path-blocked-distro'
import type { WslOrcadConnection } from './wsl-orcad-connection-types'
import type { WslOrcadConnectionStatus } from './wsl-orcad-connection-status'
import type { WslOrcadLivenessDependencies } from './wsl-orcad-liveness-state'
import { readWslOrcadLivenessRunning } from './wsl-orcad-liveness-running-read'
import { WslOrcadLivenessSupervisor } from './wsl-orcad-liveness-supervisor'

const wsl = vi.hoisted((): { listed: string[]; lists: number } => ({ listed: [], lists: 0 }))
// Only wsl.exe is faked: the running-list cache, its anchors and the stop windows are real.
vi.mock('../discovery/distro-catalog', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroCatalog>()),
  listRunningWslDistrosAsync: (
    options: Parameters<typeof DistroCatalog.listRunningWslDistrosAsync>[0]
  ) =>
    resolveRunningWslDistros(async () => {
      wsl.lists += 1
      return [...wsl.listed]
    }, options)
}))

const DISTRO = 'Ubuntu'

const connection: WslOrcadConnection = {
  distro: DISTRO,
  environmentId: 'wsl:ubuntu',
  localPort: 4000,
  remotePort: 5000,
  fullVersion: '1.0.0',
  pid: 1,
  linuxUser: null,
  defaultLinuxUser: null,
  pairingOffer: '',
  deferredUpdate: null,
  close: async () => {}
}

type RunningTarget = Parameters<WslOrcadLivenessDependencies['readRunning']>[0]
type Timer = { delayMs: number; task: () => void; cancelled: boolean }

function supervise(options: {
  proving: boolean
  readRunning: WslOrcadLivenessDependencies['readRunning']
}) {
  const timers: Timer[] = []
  const identityReads: number[] = []
  const published: WslOrcadConnectionStatus['state'][] = []
  let exitWatch: (code: number | null) => void = () => {}
  const supervisor = new WslOrcadLivenessSupervisor({
    manager: {
      ensure: async () => connection,
      get: () => connection,
      publish: (_distro, status) => published.push(status.state),
      close: async () => {},
      retireListener: async () => {}
    },
    readRunning: options.readRunning,
    readIdentity: async () => {
      // Production execs `wsl.exe -d`: into a stopped distro, that boots it.
      identityReads.push(1)
      return { distroInstance: 'boot-1', orcad: 'orcad-1' }
    },
    openWatch: async () => ({
      signal: 'ready',
      onExit: (listener) => {
        exitWatch = listener
      },
      close: () => {},
      proving: () => options.proving
    }),
    collectCensus: async () => UNVERIFIABLE_ORCAD_TERMINAL_CENSUS,
    hasUserVisibleWork: () => true,
    deferUntilRunning: () => {},
    monotonicNow: () => performance.now(),
    schedule: (delayMs, task) => {
      const timer = { delayMs, task, cancelled: false }
      timers.push(timer)
      return { cancel: () => (timer.cancelled = true) }
    },
    random: () => 0
  })
  return {
    supervisor,
    identityReads,
    published,
    exitWatch: (code: number | null) => exitWatch(code),
    /** Fires the pending heartbeat on time. */
    beat: () => {
      const heartbeat = timers.findLast((timer) => !timer.cancelled)!
      heartbeat.cancelled = true
      heartbeat.task()
    }
  }
}

describe('WSL liveness running reads', () => {
  it('tells the running read which reads are heartbeats and whether a watch proves orcad', async () => {
    const reads: RunningTarget[] = []
    const harness = supervise({
      proving: true,
      readRunning: async (target) => {
        reads.push(target)
        return { status: 'confirmed', distros: [DISTRO] }
      }
    })
    await harness.supervisor.connect(DISTRO)
    reads.length = 0

    harness.beat()
    await vi.waitFor(() => expect(reads).toHaveLength(1))
    expect(reads[0]).toEqual({ distro: DISTRO, trigger: 'heartbeat', watchProving: true })

    harness.exitWatch(1)
    await vi.waitFor(() => expect(reads.length).toBeGreaterThan(1))
    expect(reads.slice(1).every((target) => target.trigger !== 'heartbeat')).toBe(true)
    await harness.supervisor.dispose()
  })
})

// Review of #63389: an adopted holder after a restart, no watcher, no socket. Nothing reports a
// `wsl --terminate`, so a list from before it must not let the verify exec into (and boot) the distro.
describe('a heartbeat with no proving watch after an unsignalled terminate', () => {
  const platform = process.platform

  beforeAll(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'performance'] })
    Object.defineProperty(process, 'platform', { value: 'win32' })
  })

  afterAll(() => {
    Object.defineProperty(process, 'platform', { value: platform })
    vi.useRealTimers()
  })

  beforeEach(async () => {
    await vi.advanceTimersByTimeAsync(WSL_UNC_RUNNING_LEASE_MS + 1_000)
  })

  it('lists afresh and sees the stop instead of exec-ing into the distro', async () => {
    const harness = supervise({ proving: false, readRunning: readWslOrcadLivenessRunning })
    wsl.listed = [DISTRO]
    await harness.supervisor.connect(DISTRO)
    // The Git status poll lists while the distro runs.
    await resolveRunningWslDistros(async () => [DISTRO])
    harness.identityReads.length = 0
    harness.published.length = 0

    // `wsl --terminate`, unseen by Orca; the next heartbeat lands inside the lease.
    wsl.listed = []
    wsl.lists = 0
    await vi.advanceTimersByTimeAsync(5_000)
    harness.beat()
    await vi.advanceTimersByTimeAsync(1_000)

    expect(harness.identityReads).toEqual([])
    expect(wsl.lists).toBe(1)
    await harness.supervisor.dispose()
  })
})
