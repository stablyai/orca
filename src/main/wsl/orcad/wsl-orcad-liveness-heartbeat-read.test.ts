// Only a routine heartbeat may take recent proof the distro runs; an exit or re-verify must list afresh.
import { describe, expect, it, vi } from 'vitest'
import { UNVERIFIABLE_ORCAD_TERMINAL_CENSUS } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import type { WslOrcadConnection } from './wsl-orcad-connection-types'
import type { WslOrcadLivenessDependencies } from './wsl-orcad-liveness-state'
import { WslOrcadLivenessSupervisor } from './wsl-orcad-liveness-supervisor'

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

describe('WSL liveness running reads', () => {
  it('tells the running read which reads are heartbeats', async () => {
    const reads: RunningTarget[] = []
    let clock = 0
    let exitWatch: (code: number | null) => void = () => {}
    const timers: { delayMs: number; task: () => void; cancelled: boolean }[] = []
    const supervisor = new WslOrcadLivenessSupervisor({
      manager: {
        ensure: async () => connection,
        get: () => connection,
        publish: () => {},
        close: async () => {},
        retireListener: async () => {}
      },
      readRunning: async (target) => {
        reads.push(target)
        return { status: 'confirmed', distros: [DISTRO] }
      },
      readIdentity: async () => ({ distroInstance: 'boot-1', orcad: 'orcad-1' }),
      openWatch: async () => ({
        signal: 'ready',
        onExit: (listener) => {
          exitWatch = listener
        },
        close: () => {},
        proving: () => true
      }),
      collectCensus: async () => UNVERIFIABLE_ORCAD_TERMINAL_CENSUS,
      hasUserVisibleWork: () => true,
      deferUntilRunning: () => {},
      monotonicNow: () => clock,
      schedule: (delayMs, task) => {
        const timer = { delayMs, task, cancelled: false }
        timers.push(timer)
        return { cancel: () => (timer.cancelled = true) }
      },
      random: () => 0
    })
    await supervisor.connect(DISTRO)
    reads.length = 0

    const heartbeat = timers.findLast((timer) => !timer.cancelled)!
    clock += heartbeat.delayMs
    heartbeat.task()
    await vi.waitFor(() => expect(reads).toHaveLength(1))
    expect(reads[0]).toEqual({ distro: DISTRO, trigger: 'heartbeat' })

    exitWatch(1)
    await vi.waitFor(() => expect(reads.length).toBeGreaterThan(1))
    expect(reads.slice(1).every((target) => target.trigger !== 'heartbeat')).toBe(true)
    await supervisor.dispose()
  })
})
