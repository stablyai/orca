/**
 * E9 for a no-boot connect: its running check passes once, then deploy and launch run many guest
 * commands. A stop heard meanwhile (`wsl --terminate`, a holder exit) fences every later spawn, so
 * the connect fails instead of booting the distro again.
 */
import { onWslDistroGateNote } from '../discovery/wsl-background-distro-gate'
import { isWslUserActFor } from '../discovery/wsl-user-act-scope'
import type { OrcadHostTransport } from '../../managed-server/install/orcad-host-transport'
import { wslDistroHolderKey } from '../discovery/wsl-distro-holder-record'
import type { WslDistroHolder } from '../discovery/wsl-distro-holder-types'
import { WslDistroNotRunningError } from './wsl-orcad-connection-errors'
import type { WslOrcadDeployOptions } from './wsl-orcad-launch-contract'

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

/** Runs `check` before each command or upload through `transport` starts. */
function guardTransportCommands<T extends OrcadHostTransport>(transport: T, check: () => void): T {
  const guarded =
    <A extends unknown[], R>(run: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      check()
      return run.apply(transport, args)
    }
  const overrides: PropertyDescriptorMap = {
    exec: { value: guarded(transport.exec) },
    writeFile: { value: guarded(transport.writeFile) },
    uploadDirectory: { value: guarded(transport.uploadDirectory) }
  }
  const { execWithClosedStdin } = transport
  if (execWithClosedStdin) {
    overrides.execWithClosedStdin = { value: guarded(execWithClosedStdin) }
  }
  // Delegate rather than spread so prototype methods (and dispose) survive.
  return Object.create(transport, overrides)
}

// Fences a background (no-boot) sequence holds for its distro until it ends. Its connect's listener
// dials (pairing check, recovery's census) and pairing repair run after the deploy, on transports
// that its deploy fence never covered.
const heldBackgroundFences = new Map<string, Set<WslConnectStopFence>>()

/** Until `fence` is disposed, every spawn gated by `assertNoHeldBackgroundStop` checks it. */
export function holdBackgroundStopFence(distro: string, fence: WslConnectStopFence): void {
  const key = wslDistroHolderKey(distro)
  const held = heldBackgroundFences.get(key) ?? new Set<WslConnectStopFence>()
  heldBackgroundFences.set(key, held)
  held.add(fence)
  fence.onDispose(() => {
    held.delete(fence)
    if (held.size === 0 && heldBackgroundFences.get(key) === held) {
      heldBackgroundFences.delete(key)
    }
  })
}

// User connects in flight per distro: each may boot it, so the dials they share pass meanwhile.
const userConnects = new Map<string, number>()

/** A user connect (one that may boot the distro) runs until the returned release. */
export function noteUserConnectRunning(distro: string): () => void {
  const key = wslDistroHolderKey(distro)
  userConnects.set(key, (userConnects.get(key) ?? 0) + 1)
  let released = false
  return () => {
    if (released) {
      return
    }
    released = true
    const left = (userConnects.get(key) ?? 1) - 1
    if (left > 0) {
      userConnects.set(key, left)
    } else {
      userConnects.delete(key)
    }
  }
}

/** Whether work started now on `distro` runs for a background sequence, outside any user act or connect. */
export function isBackgroundFenced(distro: string): boolean {
  const key = wslDistroHolderKey(distro)
  return !isWslUserActFor(distro) && !userConnects.has(key) && heldBackgroundFences.has(key)
}

/**
 * Throws once a background sequence on `distro` heard a stop. A user act or user connect on it may
 * start it, so a check made inside or during one passes.
 */
export function assertNoHeldBackgroundStop(distro: string): void {
  const key = wslDistroHolderKey(distro)
  if (isWslUserActFor(distro) || userConnects.has(key)) {
    return
  }
  for (const fence of heldBackgroundFences.get(key) ?? []) {
    fence.assertNotStopped()
  }
}

/**
 * The loopback listener serves user and background dials alike: each command checks the background
 * fences held for `distro` right before it starts. Why not `gateSpawns`: the listener's transport
 * is also its connect's deploy transport, which a later user connect must not inherit a refusal on;
 * a dial is `exec`, one wsl.exe started right after this check.
 */
export function gateTransportOnBackgroundStops<T extends OrcadHostTransport>(
  transport: T,
  distro: string
): T {
  return guardTransportCommands(transport, () => assertNoHeldBackgroundStop(distro))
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
