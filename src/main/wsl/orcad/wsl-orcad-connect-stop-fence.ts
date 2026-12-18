/**
 * E9 for a no-boot connect: its running check passes once, then deploy and launch run many guest
 * commands. A stop heard meanwhile (`wsl --terminate`, a holder exit) fences every later spawn, so
 * the connect fails instead of booting the distro again.
 */
import { onWslDistroGateNote } from '../discovery/wsl-background-distro-gate'
import type { OrcadHostTransport } from '../../managed-server/install/orcad-host-transport'
import { wslDistroHolderKey } from '../discovery/wsl-distro-holder-record'
import type { WslDistroHolder } from '../discovery/wsl-distro-holder-types'
import { WslDistroNotRunningError } from './wsl-orcad-connection-errors'
import type { WslOrcadDeployOptions } from './wsl-orcad-launch-contract'
import { guardTransportCommands } from './wsl-orcad-transport-guard'
import { holdBackgroundStopFence, noteUserConnectRunning } from './wsl-orcad-background-stop-fences'

// A previous run's holder has no exit listener here; its process-table row is polled instead.
export const ADOPTED_HOLDER_POLL_MS = 1_000

export type WslConnectStopFence = {
  /** Throws once a stop of the distro was heard since the fence opened. */
  assertNotStopped(): void
  /** Watches an adopted holder through the process table (no wsl.exe); its exit counts as a stop. */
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
    if (note.kind === 'stopped' && wslDistroHolderKey(note.distro) === key) {
      stopped = true
    }
  })
  let poll: ReturnType<typeof setInterval> | null = null
  const releases: (() => void)[] = []
  return {
    assertNotStopped: () => {
      if (stopped) {
        throw new WslDistroNotRunningError(distro)
      }
    },
    watchAdoptedHolder: (readState) => {
      if (poll) {
        return
      }
      poll = setInterval(() => {
        void readState().then(
          (state) => {
            // Unverifiable is not a stop; only a holder proved gone is.
            stopped ||= state === 'exited'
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
 * Every command or upload through `transport` checks the fence before it starts. A WSL transport
 * also re-checks at each wsl.exe spawn: a command can wait (a cold loop self-test) between its
 * entry check and the spawn that would boot a distro stopped meanwhile.
 */
export function fenceTransportOnStop<T extends OrcadHostTransport>(
  transport: T,
  fence: WslConnectStopFence
): T {
  if ('gateSpawns' in transport && typeof transport.gateSpawns === 'function') {
    fence.onDispose(transport.gateSpawns(fence.assertNotStopped))
  }
  return guardTransportCommands(transport, fence.assertNotStopped)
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
        requireRunning: async () => {
          fence.assertNotStopped()
          return options?.requireRunning ? options.requireRunning() : true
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
    requireInstalled
  }: { requireRunning?: (distro: string) => Promise<boolean>; requireInstalled?: boolean }
): {
  options: Pick<
    WslOrcadDeployOptions,
    'holder' | 'createTransport' | 'requireRunning' | 'requireInstalled'
  >
  /** Held until the whole connect ends (`dispose`), not just its deploy; null for a user connect. */
  fence: WslConnectStopFence | null
  dispose: () => void
} {
  // Why here: the launch connect's install refusal rides with its other no-boot deploy options.
  const installed = requireInstalled ? { requireInstalled } : {}
  if (!requireRunning) {
    return {
      options: { holder, createTransport: () => transport, ...installed },
      fence: null,
      // A user connect may boot the distro: a background sequence's held fence must not refuse the
      // dials it shares with it (the listener) meanwhile.
      dispose: noteUserConnectRunning(distro)
    }
  }
  const fence = openWslConnectStopFence(distro)
  holdBackgroundStopFence(distro, fence)
  return {
    options: {
      holder: holder ? fenceHolderOnStop(holder, fence) : holder,
      createTransport: () => fenceTransportOnStop(transport, fence),
      requireRunning: async () => {
        fence.assertNotStopped()
        return requireRunning(distro)
      },
      ...installed
    },
    fence,
    dispose: fence.dispose
  }
}
