// A relaunch the slot guard refuses for good (S2 in orcad-launch-blocked.ts) stays refused: background work launches nothing
// more and the refusal's text stays up until the user connects again.
import { describe, expect, it, vi } from 'vitest'
import { OrcadLaunchBlockedError } from '../../managed-server/activation/orcad-launch-blocked'
import { UNVERIFIABLE_ORCAD_TERMINAL_CENSUS } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import type { WslOrcadConnection } from './wsl-orcad-connection-types'
import type { WslOrcadConnectionStatus } from './wsl-orcad-connection-status'
import { WslOrcadLivenessSupervisor } from './wsl-orcad-liveness-supervisor'
import { WslOrcadLaunchDeferredError } from './wsl-orcad-connection-errors'

const DISTRO = 'Ubuntu'
// Settle, stopping-list, verify and first-backoff waits fire at once; heartbeats never.
const FIRES_BELOW_MS = 30_000
const S2 = new OrcadLaunchBlockedError('S2', false)
const BACKGROUND = { noBoot: true, background: true, requireRunning: async () => true }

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

/** `foreignPort`: another uid's orcad (S2's) answers the slot's port once ours is gone. */
function harness(visible: boolean, foreignPort = false, firesBelowMs = FIRES_BELOW_MS) {
  let clock = 0
  // `dead`: the orcad is gone. `refusal`: what each launch throws (null launches orcad).
  const host: { dead: boolean; refusal: Error | null } = { dead: false, refusal: null }
  let exitWatch: (code: number | null) => void = () => {}
  const published: WslOrcadConnectionStatus[] = []
  const launches: string[] = []
  let retired = false
  const supervisor = new WslOrcadLivenessSupervisor({
    manager: {
      ensure: async () => {
        launches.push(DISTRO)
        if (host.refusal) {
          throw host.refusal
        }
        host.dead = false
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
    readIdentity: async () => ({ distroInstance: 'boot-1', orcad: host.dead ? null : 'orcad-1' }),
    openWatch: async () =>
      host.dead && !foreignPort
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
      if (delayMs < firesBelowMs) {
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
  const settled = (states = ['failed', 'idle']) =>
    vi.waitFor(() => expect(states).toContain(published.at(-1)?.state))
  // Without `heard`, liveness has not heard yet and still holds the dead orcad's listener.
  const kill = (refusal: Error | null = S2, heard = true) => {
    host.dead = true
    host.refusal = refusal
    if (heard) {
      exitWatch(1)
    }
  }
  return { supervisor, host, published, launches, settled, kill, retired: () => retired }
}

describe('WSL liveness after a lasting launch refusal', () => {
  it('launches nothing more for background work until the user connects', async () => {
    const { supervisor, published, launches, settled, kill, retired } = harness(true)
    await supervisor.connect(DISTRO)
    kill()
    await settled()
    expect(published.at(-1)).toMatchObject({ state: 'failed', reason: S2.message })
    // A dial into the dead server's bridge would spawn wsl.exe on every client reconnect.
    await vi.waitFor(() => expect(retired()).toBe(true))

    launches.length = 0
    published.length = 0
    await expect(supervisor.connect(DISTRO, BACKGROUND)).rejects.toBe(S2)
    expect(launches).toEqual([])
    expect(published).toEqual([])

    // A user's connect retries, a no-boot one too (Move to host, a focus).
    const userNoBoot = { noBoot: true, requireRunning: async () => true }
    await expect(supervisor.connect(DISTRO, userNoBoot)).rejects.toBe(S2)
    expect(launches).toEqual([DISTRO])
    await supervisor.dispose()
  })

  it('keeps the listener a successful recovery relaunched into', async () => {
    const { supervisor, settled, kill, retired } = harness(true)
    await supervisor.connect(DISTRO)
    kill(null)
    await settled(['ready'])
    await new Promise((resolve) => setTimeout(resolve))
    expect(retired()).toBe(false)
    await supervisor.dispose()
  })

  it('retires the listener once the relaunch ladder gives up', async () => {
    // Every ladder wait fires, up to its 30 s cap; heartbeats still never do.
    const { supervisor, published, settled, kill, retired } = harness(true, false, 60_000)
    await supervisor.connect(DISTRO)
    kill(new Error('connection refused'))
    await settled()
    expect(published.at(-1)).toMatchObject({ state: 'failed', reasonCode: 'restartGaveUp' })
    await vi.waitFor(() => expect(retired()).toBe(true))
    await supervisor.dispose()
  })

  it('keeps the refusal up after a user connect, not idle', async () => {
    const { supervisor, published, settled, kill } = harness(false)
    await supervisor.connect(DISTRO)
    kill(S2, false)
    await expect(supervisor.connect(DISTRO)).rejects.toBe(S2)
    await settled()
    expect(published.at(-1)).toMatchObject({ state: 'failed', reason: S2.message })
    await supervisor.dispose()
  })

  it('lets background work try once more after the user opens work on the host', async () => {
    const { supervisor, launches, settled, kill } = harness(true)
    await supervisor.connect(DISTRO)
    kill()
    await settled()
    launches.length = 0
    supervisor.forgetLaunchRefusal(DISTRO)
    await expect(supervisor.connect(DISTRO, BACKGROUND)).rejects.toBe(S2)
    expect(launches).toEqual([DISTRO])
    await supervisor.dispose()
  })

  it('drops the refusal once the serving orcad is watched again', async () => {
    const { supervisor, host, launches, settled, kill } = harness(true)
    await supervisor.connect(DISTRO)
    // An Update refused with S2 while the incumbent still serves: liveness re-arms the incumbent.
    host.refusal = S2
    await expect(supervisor.connect(DISTRO, { intent: 'update' })).rejects.toBe(S2)
    launches.length = 0
    host.refusal = null
    kill(null)
    await settled(['ready'])
    expect(launches).toEqual([DISTRO])
    await supervisor.dispose()
  })

  it('keeps the refusal when only another server answers the dead orcad port', async () => {
    const { supervisor, launches, settled, kill } = harness(true, true)
    await supervisor.connect(DISTRO)
    kill()
    await settled()
    // The user's connect re-arms the incumbent, whose port the other uid's server answers.
    await expect(supervisor.connect(DISTRO)).rejects.toBe(S2)
    launches.length = 0
    await expect(supervisor.connect(DISTRO, BACKGROUND)).rejects.toBe(S2)
    expect(launches).toEqual([])
    await supervisor.dispose()
  })

  // #72806 QA: an Update deferred because the stopped incumbent's relaunch met S2.
  it('holds a refusal an update deferral wraps, and keeps its Update/Force hints', async () => {
    const deferred = new WslOrcadLaunchDeferredError({
      outcome: 'deferred',
      distro: DISTRO,
      candidateVersion: '0.1.0+new',
      code: 'orcad_update_terminal_census_unavailable',
      reason: `${S2.message} A terminal daemon is still running.`,
      forceable: true,
      incumbentStopped: true,
      launchBlocked: S2
    })
    const { supervisor, published, launches, settled, kill } = harness(true)
    await supervisor.connect(DISTRO)
    kill(deferred)
    await settled()
    expect(published.at(-1)).toMatchObject({
      state: 'failed',
      reason: deferred.message,
      deferredUpdate: { forceable: true }
    })
    launches.length = 0
    await expect(supervisor.connect(DISTRO, BACKGROUND)).rejects.toBe(deferred)
    expect(launches).toEqual([])
    await supervisor.dispose()
  })

  it('does not hold a self-clearing check that only hit its retry cap', async () => {
    const capped = new OrcadLaunchBlockedError('M2', false)
    const { supervisor, launches, settled, kill } = harness(true)
    await supervisor.connect(DISTRO)
    kill(capped)
    await settled()
    launches.length = 0
    await expect(supervisor.connect(DISTRO, BACKGROUND)).rejects.toBe(capped)
    expect(launches).toEqual([DISTRO])
    await supervisor.dispose()
  })
})
