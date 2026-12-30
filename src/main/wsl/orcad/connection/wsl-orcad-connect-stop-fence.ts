/**
 * Keeps a no-boot connect from booting the distro: its running check passes once, then deploy and
 * launch run many guest commands. A stop proven meanwhile (a running list omits the distro) fences
 * every later spawn, so the connect fails instead of booting the distro again. A stop note that
 * proves nothing (a holder, link or loop ended) only makes the next spawn prove the distro runs
 * first, like an unasked death.
 */
import { onWslDistroGateNote } from '../../discovery/wsl-background-distro-gate'
import type { OrcadHostTransport } from '../../../managed-server/install/orcad-host-transport'
import { wslDistroHolderKey } from '../../discovery/wsl-distro-holder-record'
import type { WslDistroHolder } from '../../discovery/wsl-distro-holder-types'
import { WslDistroNotRunningError } from './wsl-orcad-connection-errors'
import type { WslOrcadDeployOptions } from '../wsl-orcad-launch-contract'
import type { WslOrcadConnectIntent } from './wsl-orcad-connection-status'
import { openWslSetUpStopFence } from '../wsl-orcad-set-up-stop-fence'
import { guardTransportCommands } from '../wsl-orcad-transport-guard'
import {
  assertNoUnprovenWslStop,
  assertRunningPastUnaskedDeaths,
  proveFencedRunningSince,
  holdBackgroundStopFence,
  noteUnprovenWslStop,
  noteUserConnectRunning
} from '../wsl-orcad-background-stop-fences'

// A previous run's holder has no exit listener here; its process-table row is polled instead.
export const ADOPTED_HOLDER_POLL_MS = 1_000

export type WslConnectStopFence = {
  /** Throws once a stop of the distro was proven since the fence opened. */
  assertNotStopped(): void
  /** `assertNotStopped`, after a running read past any unproven stop (no wsl.exe that could boot). */
  proveRunning(): Promise<void>
  /**
   * Before a wsl.exe: `proveRunning`, then, while a background sequence holds a fence for the
   * distro, a running list probed after `requestedAt` (a stop nothing reported yet leaves no mark).
   */
  proveRunningSince(requestedAt: number): Promise<void>
  /** For a synchronous spawn gate: also refuses while an unproven stop awaits `proveRunning`. */
  assertMaySpawn(): void
  /** Watches an adopted holder through the process table (no wsl.exe); its exit is an unproven stop. */
  watchAdoptedHolder(readState: () => Promise<'live' | 'exited' | 'unverifiable'>): void
  /** Runs `release` when the fence is disposed. */
  onDispose(release: () => void): void
  dispose(): void
}

export function openWslConnectStopFence(
  distro: string,
  onNote: typeof onWslDistroGateNote = onWslDistroGateNote
): WslConnectStopFence {
  const key = wslDistroHolderKey(distro)
  let stopped = false
  const unsubscribe = onNote((note) => {
    if (note.kind !== 'stopped' || wslDistroHolderKey(note.distro) !== key) {
      return
    }
    // Same classes as the unasked-death tracker: a guest shell's own exit says nothing of a stop.
    if (note.seen) {
      stopped = true
    } else if (!note.shellExit) {
      noteUnprovenWslStop(distro)
    }
  })
  const assertNotStopped = (): void => {
    if (stopped) {
      throw new WslDistroNotRunningError(distro)
    }
  }
  let holderExited = false
  let poll: ReturnType<typeof setInterval> | null = null
  const releases: (() => void)[] = []
  return {
    assertNotStopped,
    proveRunning: async () => {
      assertNotStopped()
      await assertRunningPastUnaskedDeaths(distro)
      assertNotStopped()
    },
    proveRunningSince: async (requestedAt) => {
      assertNotStopped()
      await assertRunningPastUnaskedDeaths(distro)
      await proveFencedRunningSince(distro, requestedAt)
      assertNotStopped()
    },
    assertMaySpawn: () => {
      assertNotStopped()
      assertNoUnprovenWslStop(distro)
    },
    watchAdoptedHolder: (readState) => {
      if (poll) {
        return
      }
      poll = setInterval(() => {
        void readState().then(
          (state) => {
            // Unverifiable is no exit; an exit is noted once, as a holder's own exit is.
            if (state === 'exited' && !holderExited) {
              holderExited = true
              noteUnprovenWslStop(distro)
            }
          },
          () => {}
        )
      }, ADOPTED_HOLDER_POLL_MS)
      poll.unref?.()
    },
    onDispose: (release) => {
      releases.push(release)
    },
    dispose: () => {
      for (const release of releases.splice(0)) {
        release()
      }
      unsubscribe()
      if (poll) {
        clearInterval(poll)
      }
    }
  }
}

/**
 * Every command or upload through `transport` proves the fence before it starts. A WSL transport
 * also re-checks at each wsl.exe spawn: a command can wait (a cold loop self-test) between its
 * entry check and the spawn that would boot a distro stopped meanwhile.
 */
export function fenceTransportOnStop<T extends OrcadHostTransport>(
  transport: T,
  fence: WslConnectStopFence
): T {
  if ('gateSpawns' in transport && typeof transport.gateSpawns === 'function') {
    fence.onDispose(transport.gateSpawns(fence.assertMaySpawn, fence.proveRunningSince))
  }
  return guardTransportCommands(transport, fence.proveRunning)
}

/** Runs a background sequence on `distro` holding a stop fence for it until `run` settles. */
export async function whileBackgroundFenced<T>(distro: string, run: () => Promise<T>): Promise<T> {
  const fence = openWslConnectStopFence(distro)
  holdBackgroundStopFence(distro, fence)
  try {
    return await run()
  } finally {
    fence.dispose()
  }
}

/** A holder spawn re-checks the fence too: it would boot a distro stopped since the check. */
export function fenceHolderOnStop(
  holder: WslDistroHolder,
  fence: WslConnectStopFence
): WslDistroHolder {
  return {
    ...holder,
    ensureHeld: async (distro, options) => {
      const held = await holder.ensureHeld(distro, {
        // The fence's fresh proof last, right before the holder's spawn.
        requireRunning: async () => {
          if (options?.requireRunning && !(await options.requireRunning())) {
            return false
          }
          await fence.proveRunningSince(performance.now())
          return true
        }
      })
      // A holder spawned here reports its own exit; an adopted one is only seen in the table.
      if (held.outcome === 'adopted') {
        fence.watchAdoptedHolder(() => holder.holderState(distro))
      }
      return held
    }
  }
}

/**
 * The deploy's transport, holder and re-check; a no-boot connect (with `requireRunning`) fences them
 * and holds its fence until `dispose`, which the connect calls once it ends.
 */
export function wslConnectDeploySpawns(
  distro: string,
  transport: OrcadHostTransport,
  { holder }: { holder?: WslDistroHolder },
  {
    requireRunning,
    requireInstalled,
    endOnStop,
    signal
  }: Pick<WslOrcadConnectIntent, 'requireRunning' | 'requireInstalled' | 'endOnStop' | 'signal'>
): {
  options: Pick<
    WslOrcadDeployOptions,
    'holder' | 'createTransport' | 'requireRunning' | 'requireInstalled' | 'signal'
  >
  /** Held until the whole connect ends (`dispose`), not just its deploy; null for a user connect. */
  fence: WslConnectStopFence | null
  /** For a set-up the user clicked: throws once its distro is proven stopped. */
  assertSetUpRunning?: () => Promise<void>
  /** A failure of the connect, or the stop that caused it. */
  explain?: (error: unknown) => Promise<unknown>
  dispose: () => void
} {
  // Why here: the launch connect's install refusal rides with its other no-boot deploy options.
  const installed = requireInstalled ? { requireInstalled } : {}
  if (!requireRunning) {
    const setUp = endOnStop ? openWslSetUpStopFence(distro, transport, holder) : null
    const release = noteUserConnectRunning(distro)
    return {
      options: {
        holder: setUp?.holder ?? holder,
        createTransport: () => transport,
        ...installed,
        ...(setUp ? { signal: AbortSignal.any([setUp.signal, ...(signal ? [signal] : [])]) } : {})
      },
      fence: null,
      ...(setUp ? { assertSetUpRunning: setUp.assertRunning, explain: setUp.explain } : {}),
      // A user connect may boot the distro: a background sequence's held fence must not refuse the
      // dials it shares with it (the listener) meanwhile.
      dispose: () => {
        setUp?.dispose()
        release()
      }
    }
  }
  const fence = openWslConnectStopFence(distro)
  holdBackgroundStopFence(distro, fence)
  return {
    options: {
      holder: holder ? fenceHolderOnStop(holder, fence) : holder,
      createTransport: () => fenceTransportOnStop(transport, fence),
      requireRunning: async () => {
        await fence.proveRunning()
        return requireRunning(distro)
      },
      ...installed
    },
    fence,
    dispose: fence.dispose
  }
}
