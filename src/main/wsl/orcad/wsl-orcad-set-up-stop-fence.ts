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
import { WslDistroStoppedInSetUpError } from './wsl-orcad-connection-errors'

export type WslSetUpStopFence = {
  /** The deploy's holder. It is first held after a command ran, so the fence closes there. */
  holder: WslDistroHolder | undefined
  /** `error`, or the stop that caused it. */
  explain: (error: unknown) => Promise<unknown>
  dispose: () => void
}

export function openWslSetUpStopFence(
  distro: string,
  transport: OrcadHostTransport,
  holder: WslDistroHolder | undefined
): WslSetUpStopFence {
  const key = wslDistroHolderKey(distro)
  const releases: (() => void)[] = []
  let closed = false
  let stopped = false
  // The last sign that it may be stopping; WSL still lists it for a while then.
  let diedAt: number | null = null
  let holds: 'not-yet' | 'held' | 'ended' = 'not-yet'

  const assertNotStopped = (): void => {
    if (stopped) {
      throw new WslDistroStoppedInSetUpError(distro)
    }
  }
  const isWitnessed = async (): Promise<boolean> => {
    if (!isWslDistroWitnessedRunning(distro)) {
      return false
    }
    await settleQueuedWslExits()
    return isWslDistroWitnessedRunning(distro)
  }
  /** An unreadable list proves no stop, so the user's set-up goes on. */
  const proveRunning = async (requestedAt: number): Promise<void> => {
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
        ? await readWslDistroRunningState(distro, { startedAfter: requestedAt })
        : await confirmWslDistroRunsPastDeath(distro, checked, { retryUnverifiable: true })
    if (state === 'stopped') {
      stopped = true
      noteWslDistroMayHaveStopped(distro, { seen: true })
    }
    assertNotStopped()
    if (diedAt !== checked) {
      return proveRunning(requestedAt)
    }
    if (state === 'running') {
      diedAt = null
    }
  }
  const close = (): void => {
    if (closed) {
      return
    }
    closed = true
    releases.push(
      onWslDistroGateNote((note) => {
        if (note.kind !== 'stopped' || note.shellExit || wslDistroHolderKey(note.distro) !== key) {
          return
        }
        stopped ||= note.seen === true
        diedAt = performance.now()
      })
    )
    if ('gateSpawns' in transport && typeof transport.gateSpawns === 'function') {
      releases.push(transport.gateSpawns(assertNotStopped, proveRunning))
    }
  }
  return {
    holder: holder && {
      ...holder,
      ensureHeld: async (name, options) => {
        close()
        const held = await holder.ensureHeld(name, {
          requireRunning: async () => {
            await proveRunning(performance.now())
            return (await options?.requireRunning?.()) ?? true
          }
        })
        holds = 'held'
        return held
      }
    },
    explain: async (error) => {
      if (!closed || error instanceof WslDistroStoppedInSetUpError) {
        return error
      }
      if (!(await isWitnessed())) {
        // What failed may have been killed by a stop WSL doesn't show yet.
        diedAt ??= performance.now()
      }
      return proveRunning(performance.now()).then(
        () => error,
        (stop: unknown) => stop
      )
    },
    dispose: () => releases.splice(0).forEach((release) => release())
  }
}
