/**
 * E9 for the wsl.exe a background (no-boot) sequence starts after its deploy: its connect's listener
 * dials (pairing check, recovery's census), a pairing repair, and recovery's arm. Each sequence
 * holds its stop fence here until it ends; those spawns check every fence held for their distro.
 */
import type { RemoteCommandChannel } from '../../managed-server/install/remote-install-transport'
import type { OrcadHostTransport } from '../../managed-server/install/orcad-host-transport'
import { noteWslDistroMayHaveStopped } from '../discovery/wsl-background-distro-gate'
import { wslDistroHolderKey } from '../discovery/wsl-distro-holder-record'
import { isWslUserActFor } from '../discovery/wsl-user-act-scope'
import { confirmWslDistroRunsPastDeath } from './wsl-orcad-background-death-check'
import { WslDistroNotRunningError } from './wsl-orcad-connection-errors'
import { guardTransportCommands } from './wsl-orcad-transport-guard'

/** The part of a connect stop fence this registry uses. */
export type HeldBackgroundStopFence = {
  assertNotStopped(): void
  onDispose(release: () => void): void
}

const heldBackgroundFences = new Map<string, Set<HeldBackgroundStopFence>>()
// A held sequence's wsl.exe that died unasked, per distro (when the latest one died): `wsl
// --terminate` kills it before any stop note lands, so the next spawn first proves the distro runs.
const unaskedDeaths = new Map<string, number>()
const confirming = new Map<string, Promise<void>>()

/** Until `fence` is disposed, every spawn gated by `assertNoHeldBackgroundStop` checks it. */
export function holdBackgroundStopFence(distro: string, fence: HeldBackgroundStopFence): void {
  const key = wslDistroHolderKey(distro)
  const held = heldBackgroundFences.get(key) ?? new Set<HeldBackgroundStopFence>()
  heldBackgroundFences.set(key, held)
  held.add(fence)
  fence.onDispose(() => {
    held.delete(fence)
    if (held.size === 0 && heldBackgroundFences.get(key) === held) {
      heldBackgroundFences.delete(key)
      unaskedDeaths.delete(key)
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

function exempt(distro: string): boolean {
  return isWslUserActFor(distro) || userConnects.has(wslDistroHolderKey(distro))
}

/** Whether work started now on `distro` runs for a background sequence, outside any user act or connect. */
export function isBackgroundFenced(distro: string): boolean {
  return !exempt(distro) && heldBackgroundFences.has(wslDistroHolderKey(distro))
}

/**
 * Throws once a background sequence on `distro` heard a stop. A user act or user connect on it may
 * start it, so a check made inside or during one passes.
 */
export function assertNoHeldBackgroundStop(distro: string): void {
  if (exempt(distro)) {
    return
  }
  for (const fence of heldBackgroundFences.get(wslDistroHolderKey(distro)) ?? []) {
    fence.assertNotStopped()
  }
}

/** A held sequence's wsl.exe ended though nothing asked it to: `distro` may be stopping. */
export function noteBackgroundSpawnDiedUnasked(distro: string): void {
  if (isBackgroundFenced(distro)) {
    unaskedDeaths.set(wslDistroHolderKey(distro), performance.now())
  }
}

/**
 * `assertNoHeldBackgroundStop`, and past an unasked death, a running read that can't boot the
 * distro. Not running trips every held fence (a stop note); unverifiable refuses this spawn only.
 */
export async function assertBackgroundStillRunning(distro: string): Promise<void> {
  assertNoHeldBackgroundStop(distro)
  const key = wslDistroHolderKey(distro)
  if (!unaskedDeaths.has(key) || !isBackgroundFenced(distro)) {
    return
  }
  let pending = confirming.get(key)
  if (!pending) {
    pending = confirmRunningPastDeath(distro, key).finally(() => confirming.delete(key))
    confirming.set(key, pending)
  }
  await pending
  assertNoHeldBackgroundStop(distro)
}

async function confirmRunningPastDeath(distro: string, key: string): Promise<void> {
  const diedAt = unaskedDeaths.get(key) ?? performance.now()
  const state = await confirmWslDistroRunsPastDeath(distro, diedAt)
  if (state === 'running') {
    // A later death keeps its own claim on the next spawn.
    if (unaskedDeaths.get(key) === diedAt) {
      unaskedDeaths.delete(key)
    }
    return
  }
  if (state === 'stopped') {
    noteWslDistroMayHaveStopped(distro)
  }
  throw new WslDistroNotRunningError(distro)
}

/**
 * Reports a command's wsl.exe that exits non-zero or by a signal though the desktop neither closed
 * it nor ended its stdin: a terminate kills it before its stop note lands.
 */
function observeUnaskedDeath(distro: string, channel: RemoteCommandChannel): RemoteCommandChannel {
  let asked = false
  const close = channel.close.bind(channel)
  channel.close = () => {
    asked = true
    close()
  }
  channel.once('exit', (code: number | null, signal: NodeJS.Signals | null) => {
    if (asked || channel.writableEnded || channel.destroyed || (code === 0 && !signal)) {
      return
    }
    noteBackgroundSpawnDiedUnasked(distro)
  })
  return channel
}

/**
 * The loopback listener (and a liveness read) serves user and background work alike: each command
 * checks the background fences held for `distro` right before it starts, and its wsl.exe dying
 * unasked makes the next one prove the distro runs. Why not `gateSpawns`: the listener's transport
 * is also its connect's deploy transport, which a later user connect must not inherit a refusal on;
 * a dial is `exec`, one wsl.exe started right after this check.
 */
export function gateTransportOnBackgroundStops<T extends OrcadHostTransport>(
  transport: T,
  distro: string
): T {
  return guardTransportCommands(
    transport,
    () => assertBackgroundStillRunning(distro),
    (channel) => observeUnaskedDeath(distro, channel)
  )
}
