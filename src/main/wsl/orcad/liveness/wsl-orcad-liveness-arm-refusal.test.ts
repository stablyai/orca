// A background arm whose rechecks the test answers: generation safety, and what liveness does
// with a refused or failed arm.
import { describe, expect, it, vi } from 'vitest'
import { UNVERIFIABLE_ORCAD_TERMINAL_CENSUS } from '#shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import {
  WslDistroConfirmedStoppedError,
  WslDistroUnverifiableConnectError
} from '../connection/wsl-orcad-connection-errors'
import type { WslOrcadConnectionStatus } from '../connection/wsl-orcad-connection-status'
import type { WslOrcadConnection } from '../connection/wsl-orcad-connection-types'
import { WslOrcadLivenessSupervisor } from './wsl-orcad-liveness-supervisor'

/** A supervisor whose background arm's rechecks the test answers, one by one. */
function supervisedWithRechecks(distro: string, ensureError?: Error) {
  const connection: WslOrcadConnection = {
    distro,
    environmentId: `wsl:${distro}`,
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
  let clock = 0
  let orcad = 'orcad-1'
  const watches: { closes: number; exit: (code: number | null) => void }[] = []
  const rechecks: PromiseWithResolvers<void>[] = []
  let runningReads = 0
  let ensures = 0
  let identityError: Error | null = null
  let watchHold: { reached: () => void; released: Promise<void> } | null = null
  let retires = 0
  const published: WslOrcadConnectionStatus['state'][] = []
  const deferred: (() => unknown)[] = []
  const supervisor = new WslOrcadLivenessSupervisor({
    manager: {
      // Only the first connect deploys when `ensureError` is set; later ones fail with it.
      ensure: async () => {
        ensures += 1
        if (ensureError && ensures > 1) {
          throw ensureError
        }
        return connection
      },
      get: () => connection,
      publish: (_distro, status) => published.push(status.state),
      close: async () => {},
      retireListener: async () => {
        retires += 1
      }
    },
    readRunning: async () => {
      runningReads += 1
      return { status: 'confirmed', distros: [distro] }
    },
    readIdentity: async () => {
      const failure = identityError
      identityError = null
      if (failure) {
        throw failure
      }
      return { distroInstance: 'boot-1', orcad }
    },
    openWatch: async () => {
      const hold = watchHold
      watchHold = null
      hold?.reached()
      await hold?.released
      const watch = { closes: 0, exit: (_code: number | null) => {} }
      watches.push(watch)
      return {
        signal: 'ready',
        onExit: (listener) => {
          watch.exit = listener
        },
        close: () => {
          watch.closes += 1
        },
        proving: () => true
      }
    },
    assertStillRunning: () => {
      const recheck = Promise.withResolvers<void>()
      rechecks.push(recheck)
      return recheck.promise
    },
    collectCensus: async () => UNVERIFIABLE_ORCAD_TERMINAL_CENSUS,
    hasUserVisibleWork: () => true,
    deferUntilRunning: (_distro, _key, verify) => {
      deferred.push(verify)
      return () => {}
    },
    monotonicNow: () => clock,
    schedule: (delayMs, task) => {
      let cancelled = false
      if (delayMs < 30_000) {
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
  return {
    supervisor,
    published,
    deferred,
    retires: () => retires,
    watches,
    rechecks,
    runningReads: () => runningReads,
    replaceOrcad: () => {
      orcad = 'orcad-2'
    },
    failNextIdentity: (error: Error) => {
      identityError = error
    },
    /** The next watch probe waits for `release`; `reached` settles once it started. */
    holdNextWatch: () => {
      const reached = Promise.withResolvers<void>()
      const released = Promise.withResolvers<void>()
      watchHold = { reached: reached.resolve, released: released.promise }
      return { reached: reached.promise, release: released.resolve }
    }
  }
}

describe("a background arm's refused recheck", () => {
  it("leaves a newer user connect's watch alone", async () => {
    const run = supervisedWithRechecks('GenerationDistro')
    await run.supervisor.connect('GenerationDistro')
    // orcad was replaced: recovery reconnects and arms, holding at its recheck past the watch.
    run.replaceOrcad()
    run.watches[0].exit(1)
    await vi.waitFor(() => expect(run.rechecks).toHaveLength(1))
    run.rechecks[0].resolve()
    await vi.waitFor(() => expect(run.rechecks).toHaveLength(2))
    // The user connects meanwhile and arms its own watch.
    await run.supervisor.connect('GenerationDistro')
    const userWatch = run.watches.at(-1)
    // Recovery's held read then comes back unverifiable.
    run.rechecks[1].reject(new WslDistroUnverifiableConnectError('GenerationDistro'))
    await vi.waitFor(() => expect(run.runningReads()).toBeGreaterThan(0))
    expect(userWatch?.closes).toBe(0)
    await run.supervisor.dispose()
  })

  it('writes nothing after its first recheck once a user connect superseded it', async () => {
    const run = supervisedWithRechecks('StaleArmDistro')
    const background = run.supervisor.connect('StaleArmDistro', {
      requireRunning: async () => true
    })
    await vi.waitFor(() => expect(run.rechecks).toHaveLength(1))
    // The user connects while the background arm waits on its first recheck.
    await run.supervisor.connect('StaleArmDistro')
    const userWatch = run.watches.at(-1)
    run.rechecks[0].resolve()
    await background
    // The stale arm went no further: no second recheck, watch or identity of its own.
    expect(run.rechecks).toHaveLength(1)
    expect(run.watches).toHaveLength(1)
    expect(userWatch?.closes).toBe(0)
    await run.supervisor.dispose()
  })

  it("drops a proven stop's deferred verify once a newer connect took over", async () => {
    const run = supervisedWithRechecks('DeferredDistro')
    const background = run.supervisor.connect('DeferredDistro', {
      requireRunning: async () => true
    })
    await vi.waitFor(() => expect(run.rechecks).toHaveLength(1))
    run.rechecks[0].reject(new WslDistroConfirmedStoppedError('DeferredDistro'))
    await expect(background).rejects.toBeInstanceOf(WslDistroConfirmedStoppedError)
    expect(run.published).toContain('distro-stopped')
    expect(run.deferred).toHaveLength(1)
    await run.supervisor.connect('DeferredDistro')
    const reads = run.runningReads()
    // The running edge arrives after the user's connect: its verify belongs to the stop it outlived.
    run.deferred[0]()
    expect(run.runningReads()).toBe(reads)
    await run.supervisor.dispose()
  })
})
