// A relaunch the slot guard refuses for good (S2) stays refused: background work launches nothing
// more and the refusal's text stays up until the user connects again.
import { describe, expect, it, vi } from 'vitest'
import { OrcadLaunchBlockedError } from '../../managed-server/activation/orcad-launch-blocked'
import { UNVERIFIABLE_ORCAD_TERMINAL_CENSUS } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import type { WslOrcadConnection } from './wsl-orcad-connection-types'
import type { WslOrcadConnectionStatus } from './wsl-orcad-connection-status'
import { WslOrcadLivenessSupervisor } from './wsl-orcad-liveness-supervisor'

const DISTRO = 'Ubuntu'
// Settle, stopping-list, verify and first-backoff waits fire at once; heartbeats never.
const FIRES_BELOW_MS = 30_000
const S2 = new OrcadLaunchBlockedError('S2', false)

function connection(pid: number): WslOrcadConnection {
  return {
    distro: DISTRO,
    environmentId: 'wsl:ubuntu',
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

function harness(visible: boolean) {
  let clock = 0
  let dead = false
  let exitWatch: (code: number | null) => void = () => {}
  const published: WslOrcadConnectionStatus[] = []
  const launches: string[] = []
  let retired = false
  const supervisor = new WslOrcadLivenessSupervisor({
    manager: {
      ensure: async () => {
        launches.push(DISTRO)
        if (dead) {
          throw S2
        }
        retired = false
        return connection(1)
      },
      get: () => (retired ? null : connection(1)),
      publish: (_distro, status) => published.push(status),
      close: async () => {},
      retireListener: async () => {
        retired = true
      }
    },
    readRunning: async () => ({ status: 'confirmed', distros: [DISTRO] }),
    readIdentity: async () => ({ distroInstance: 'boot-1', orcad: dead ? null : 'orcad-1' }),
    openWatch: async () =>
      dead
        ? { signal: 'refused', onExit: () => {}, close: () => {}, proving: () => false }
        : {
            signal: 'ready',
            onExit: (listener) => {
              exitWatch = listener
            },
            close: () => {},
            proving: () => true
          },
    collectCensus: async () => UNVERIFIABLE_ORCAD_TERMINAL_CENSUS,
    hasUserVisibleWork: () => visible,
    deferUntilRunning: () => {},
    monotonicNow: () => clock,
    schedule: (delayMs, task) => {
      let cancelled = false
      if (delayMs < FIRES_BELOW_MS) {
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
  const settled = () =>
    vi.waitFor(() => expect(['failed', 'idle']).toContain(published.at(-1)?.state))
  // Without the exit, liveness has not heard yet and still holds the dead orcad's listener.
  const kill = (heard = true) => {
    dead = true
    if (heard) {
      exitWatch(1)
    }
  }
  return { supervisor, published, launches, settled, kill }
}

describe('WSL liveness after a lasting launch refusal', () => {
  it('launches nothing more for background work until the user connects', async () => {
    const { supervisor, published, launches, settled, kill } = harness(true)
    await supervisor.connect(DISTRO)
    kill()
    await settled()
    expect(published.at(-1)).toMatchObject({ state: 'failed', reason: S2.message })

    launches.length = 0
    published.length = 0
    const background = { requireRunning: async () => true }
    await expect(supervisor.connect(DISTRO, background)).rejects.toBe(S2)
    await expect(supervisor.connect(DISTRO, background)).rejects.toBe(S2)
    expect(launches).toEqual([])
    expect(published).toEqual([])

    await expect(supervisor.connect(DISTRO)).rejects.toBe(S2)
    expect(launches).toEqual([DISTRO])
    await supervisor.dispose()
  })

  it('lets background work try once more after the user opens work on the host', async () => {
    const { supervisor, launches, settled, kill } = harness(true)
    await supervisor.connect(DISTRO)
    kill()
    await settled()
    launches.length = 0
    supervisor.forgetLaunchRefusal(DISTRO)
    await expect(supervisor.connect(DISTRO, { requireRunning: async () => true })).rejects.toBe(S2)
    expect(launches).toEqual([DISTRO])
    await supervisor.dispose()
  })

  it('keeps the refusal up after a user connect, not idle', async () => {
    const { supervisor, published, settled, kill } = harness(false)
    await supervisor.connect(DISTRO)
    kill(false)
    await expect(supervisor.connect(DISTRO)).rejects.toBe(S2)
    await settled()
    expect(published.at(-1)).toMatchObject({ state: 'failed', reason: S2.message })
    await supervisor.dispose()
  })
})
