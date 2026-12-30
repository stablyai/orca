/**
 * Keeps a set-up the user clicked from starting its distro a second time. The click may start it;
 * once a command has run there, `wsl --terminate`, `wsl --shutdown` or an idle stop ends the set-up,
 * and nothing of it, clean-up included, starts another wsl.exe. A slow cold start is before that.
 */
import type { OrcadHostTransport } from '../../managed-server/install/orcad-host-transport'
import {
  noteWslDistroMayHaveStopped,
  onWslDistroGateNote,
  readWslDistroRunningState
} from '../discovery/wsl-background-distro-gate'
import { wslDistroHolderKey } from '../discovery/wsl-distro-holder-record'
import type { WslDistroHolder } from '../discovery/wsl-distro-holder-types'
import { isWslDistroWitnessedRunning, settleQueuedWslExits } from '../execution/wsl-running-witness'
import { confirmWslDistroRunsPastDeath } from './wsl-orcad-background-death-check'
import {
  isNoBootRefusal,
  WslDistroStoppedInSetUpError
} from './connection/wsl-orcad-connection-errors'

export type WslSetUpStopFence = {
  /** The deploy's holder. It is first held after a command ran, so the fence closes there. */
  holder: WslDistroHolder | undefined
  /** Throws once the distro is proven stopped. */
  assertRunning: () => Promise<void>
  /** `error`, or the stop that caused it. */
  explain: (error: unknown) => Promise<unknown>
  /** Aborted by the proven stop, so a step without a wsl.exe, such as a download, ends too. */
  signal: AbortSignal
  dispose: () => void
}

const openFences = new Map<string, (transport: OrcadHostTransport) => void>()

/** A second transport of the distro's running set-up, such as another account's, ends with it too. */
export function endWithWslSetUp(distro: string, transport: OrcadHostTransport): void {
  openFences.get(wslDistroHolderKey(distro))?.(transport)
}

export function openWslSetUpStopFence(
  distro: string,
  transport: OrcadHostTransport,
  holder: WslDistroHolder | undefined
): WslSetUpStopFence {
  const key = wslDistroHolderKey(distro)
  const releases: (() => void)[] = []
  let closedAt: number | null = null
  const stop = new AbortController()
  // The last sign that it may be stopping; WSL still lists it for a while then.
  let diedAt: number | null = null
  let holds: 'not-yet' | 'held' | 'ended' = 'not-yet'

  const assertNotStopped = (): void => {
    stop.signal.throwIfAborted()
  }
  const isWitnessed = async (): Promise<boolean> => {
    if (!isWslDistroWitnessedRunning(distro)) {
      return false
    }
    await settleQueuedWslExits()
    return isWslDistroWitnessedRunning(distro)
  }
  /** An unreadable list proves no stop, so the user's set-up goes on, but without a second try. */
  const proveRunning = async (requestedAt: number, secondTryOf?: Error): Promise<void> => {
    if (secondTryOf) {
      close()
    }
    const since = closedAt
    if (since === null) {
      return
    }
    assertNotStopped()
    const witnessed = await isWitnessed()
    // An adopted holder reports no exit; only the process table shows it.
    if (!witnessed && holds === 'held' && (await holder?.holderState(distro)) === 'exited') {
      holds = 'ended'
      diedAt ??= performance.now()
    }
    const checked = diedAt
    if (checked === null && witnessed) {
      return
    }
    const state =
      checked === null
        ? await readWslDistroRunningState(distro, {
            // An older list may be from before the first command started the distro.
            startedAfter: Math.max(requestedAt, since)
          })
        : await confirmWslDistroRunsPastDeath(distro, Math.max(checked, since), {
            retryUnverifiable: true
          })
    if (state === 'stopped') {
      stop.abort(new WslDistroStoppedInSetUpError(distro))
      noteWslDistroMayHaveStopped(distro, { seen: true })
    }
    assertNotStopped()
    if (diedAt !== checked) {
      return proveRunning(requestedAt, secondTryOf)
    }
    if (secondTryOf && state === 'unverifiable') {
      throw secondTryOf
    }
    if (state === 'running') {
      diedAt = null
    }
  }
  const close = (): void => {
    if (closedAt !== null) {
      return
    }
    closedAt = performance.now()
  }
  releases.push(
    onWslDistroGateNote((note) => {
      const other = note.kind !== 'stopped' || wslDistroHolderKey(note.distro) !== key
      // While the click starts the distro, lists still omit it.
      if (other || note.shellExit || (note.seen && closedAt === null)) {
        return
      }
      // Not even a `seen` one is proof: its list may be from before the set-up started the distro.
      diedAt = performance.now()
      void proveRunning(diedAt).catch(() => {})
    })
  )
  const gate = (gated: OrcadHostTransport): void => {
    if ('gateSpawns' in gated && typeof gated.gateSpawns === 'function') {
      releases.push(gated.gateSpawns(assertNotStopped, proveRunning))
    }
  }
  // From the start, so its first loop's death is heard; it refuses nothing before the fence closes.
  gate(transport)
  openFences.set(key, gate)
  return {
    holder: holder && {
      ...holder,
      ensureHeld: async (name, options) => {
        close()
        for (;;) {
          let asked = false
          try {
            const held = await holder.ensureHeld(name, {
              requireRunning: async () => {
                asked = true
                await proveRunning(performance.now())
                return (await options?.requireRunning?.()) ?? true
              }
            })
            holds = 'held'
            return held
          } catch (error) {
            // It joined a background ensure; that one's refusal isn't the user's.
            if (asked || !isNoBootRefusal(error)) {
              throw error
            }
          }
        }
      }
    },
    assertRunning: () => proveRunning(performance.now()),
    signal: stop.signal,
    explain: async (error) => {
      if (closedAt === null || error instanceof WslDistroStoppedInSetUpError) {
        return error
      }
      const held = holds === 'held' && (await holder?.holderState(distro)) === 'live'
      if (!held && !(await isWitnessed())) {
        // What failed may have been killed by a stop WSL doesn't show yet.
        diedAt ??= performance.now()
      }
      return proveRunning(performance.now()).then(
        () => error,
        (ended: unknown) => ended
      )
    },
    dispose: () => {
      releases.splice(0).forEach((release) => release())
      if (openFences.get(key) === gate) {
        openFences.delete(key)
      }
    }
  }
}
