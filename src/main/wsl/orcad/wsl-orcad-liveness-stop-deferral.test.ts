// A stop's wait for a running distro: an idle stop never relaunches, and a stopped host stops asking.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runProcess } from '@orca/process-host'
import { UNVERIFIABLE_ORCAD_TERMINAL_CENSUS } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import type { SystemPowerLifecycleListener } from '../../power/system-power-lifecycle'
import {
  deferUntilWslDistroRunning,
  noteWslDistrosRunning
} from '../discovery/wsl-background-distro-gate'
import {
  awaitsWslDistroStart,
  createWslStoppedDistroRecheck,
  WSL_STOPPED_DISTRO_RECHECK_MS
} from '../host-lifecycle/wsl-stopped-distro-recheck'
import type { WslOrcadConnection } from './wsl-orcad-connection-types'
import type { WslOrcadConnectionStatus } from './wsl-orcad-connection-status'
import { WslOrcadLivenessSupervisor } from './wsl-orcad-liveness-supervisor'
import type { WslOrcadConnectOptions } from './wsl-orcad-connection'
import { WSL_ORCAD_HEARTBEAT_MS } from './wsl-orcad-liveness-state'

vi.mock('@orca/process-host', () => ({ runProcess: vi.fn(), runProcessSync: vi.fn() }))
vi.mock('../discovery/wsl-installation', () => ({
  peekWslInstallation: vi.fn(() => 'present'),
  peekWslInstallationAndRefreshIfDue: vi.fn(() => 'present'),
  readWslInstallation: vi.fn(async () => 'present')
}))
vi.mock('../discovery/wsl-discovery-change', () => ({ notifyWslDiscoveryChanged: vi.fn() }))

let runningReads = 0

beforeEach(() => {
  vi.stubGlobal('process', { ...process, platform: 'win32' })
  runningReads = 0
  vi.mocked(runProcess).mockImplementation(async (spec) => {
    runningReads += spec.args?.includes('--running') ? 1 : 0
    const bytes = Buffer.from('Ubuntu\r\n', 'utf16le')
    return { code: 0, signal: null, stdout: '', stdoutBytes: bytes, stderr: '', timedOut: false }
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function connection(distro: string, pid: number): WslOrcadConnection {
  return {
    distro,
    environmentId: `wsl:${distro.toLowerCase()}`,
    localPort: 4000,
    remotePort: 5000,
    fullVersion: '1.0.0',
    pid,
    linuxUser: null,
    defaultLinuxUser: null,
    pairingOffer: '',
    deferredUpdate: null,
    close: async () => {}
  }
}

/** A connected host whose distro then stops (or reboots) while Orca sleeps; resume re-verifies it. */
async function hostAfterResume(
  distro: string,
  options: { idleStopped: boolean; boot: string; visible?: boolean }
) {
  let running = [distro]
  let boot = 'boot-1'
  let power: SystemPowerLifecycleListener | null = null
  const published: WslOrcadConnectionStatus['state'][] = []
  const launches: number[] = []
  const ensured: WslOrcadConnectOptions[] = []
  const requireRunning = vi.fn(async () => true)
  let clock = 0
  const supervisor = new WslOrcadLivenessSupervisor({
    manager: {
      ensure: async (_distro, connectOptions = {}) => {
        ensured.push(connectOptions)
        launches.push(launches.length)
        return connection(distro, launches.length)
      },
      get: () => connection(distro, 1),
      publish: (_distro, status) => published.push(status.state),
      close: async () => {},
      retireListener: async () => {}
    },
    readRunning: async () => ({ status: 'confirmed', distros: running }),
    readIdentity: async () => ({ distroInstance: boot, orcad: 'orcad-1' }),
    openWatch: async () => ({
      signal: 'ready',
      onExit: () => {},
      close: () => {},
      proving: () => true
    }),
    collectCensus: async () => UNVERIFIABLE_ORCAD_TERMINAL_CENSUS,
    wasIdleStopped: () => options.idleStopped,
    hasUserVisibleWork: () => options.visible ?? true,
    requireRunning,
    deferUntilRunning: deferUntilWslDistroRunning,
    subscribePower: (listener) => {
      power = listener
      return () => {}
    },
    monotonicNow: () => clock,
    // Settle and first-backoff waits fire at once; heartbeats never.
    schedule: (delayMs, task) => {
      let cancelled = false
      if (delayMs < WSL_ORCAD_HEARTBEAT_MS) {
        queueMicrotask(() => {
          if (!cancelled) {
            clock += delayMs
            task()
          }
        })
      }
      return { cancel: () => (cancelled = true) }
    },
    random: () => 0
  })
  await supervisor.connect(distro)
  launches.length = 0
  ensured.length = 0
  published.length = 0
  running = options.boot === 'stopped' ? [] : [distro]
  boot = options.boot
  power!.onSuspend()
  power!.onResume()
  await vi.waitFor(() => expect(published.length).toBeGreaterThan(0))
  return {
    supervisor,
    published,
    launches,
    ensured,
    requireRunning,
    startElsewhere: () => {
      running = [distro]
      boot = 'boot-2'
    }
  }
}

async function focusReads(times: number): Promise<number> {
  let clock = 0
  const recheck = createWslStoppedDistroRecheck(() => clock)
  const before = runningReads
  for (let focus = 0; focus < times; focus += 1) {
    clock += WSL_STOPPED_DISTRO_RECHECK_MS
    await recheck(awaitsWslDistroStart())
  }
  return runningReads - before
}

it('leaves an idle-stopped host down after its distro reboots', async () => {
  const { supervisor, published, launches } = await hostAfterResume('Debian', {
    idleStopped: true,
    boot: 'boot-2'
  })
  expect(published).toEqual(['idle'])
  expect(launches).toEqual([])
  await supervisor.dispose()
})

it('keeps focus from reading or reconnecting for an idle-stopped host started elsewhere', async () => {
  const host = await hostAfterResume('Alpine', { idleStopped: true, boot: 'stopped' })
  expect(host.published).toEqual(['distro-stopped'])
  host.startElsewhere()
  expect(awaitsWslDistroStart()).toBe(false)
  expect(await focusReads(3)).toBe(0)
  expect(host.launches).toEqual([])
  await host.supervisor.dispose()
})

it('stops focus reads once a stopped host is disconnected', async () => {
  const host = await hostAfterResume('Fedora', { idleStopped: false, boot: 'stopped' })
  expect(host.published).toEqual(['distro-stopped'])
  expect(awaitsWslDistroStart()).toBe(true)
  await host.supervisor.stop('Fedora')
  expect(await focusReads(3)).toBe(0)
})

it('reconnects a visible host, without booting, once its stopped distro starts elsewhere', async () => {
  const host = await hostAfterResume('Rocky', { idleStopped: false, boot: 'stopped' })
  expect(host.published).toEqual(['distro-stopped'])
  host.startElsewhere()
  noteWslDistrosRunning(['Rocky'])
  await vi.waitFor(() => expect(host.published.at(-1)).toBe('ready'))
  expect(host.launches).toHaveLength(1)
  expect(host.ensured[0]?.requireRunning).toBe(host.requireRunning)
  await host.supervisor.dispose()
})

it('leaves a host with no visible work idle once its stopped distro starts elsewhere', async () => {
  const host = await hostAfterResume('Oracle', {
    idleStopped: false,
    boot: 'stopped',
    visible: false
  })
  host.startElsewhere()
  noteWslDistrosRunning(['Oracle'])
  await vi.waitFor(() => expect(host.published.at(-1)).toBe('idle'))
  expect(host.launches).toEqual([])
  await host.supervisor.dispose()
})
