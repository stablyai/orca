/**
 * E9 for the wsl.exe a background (no-boot) sequence starts after its deploy: its connect's listener
 * dials (pairing check, recovery's census), a pairing repair, and recovery's arm. Each sequence
 * holds its stop fence here until it ends; those spawns check every fence held for their distro.
 */
import type { RemoteCommandChannel } from '../../managed-server/install/remote-install-transport'
import type { OrcadHostTransport } from '../../managed-server/install/orcad-host-transport'
import {
  noteWslDistroMayHaveStopped,
  onWslDistroGateNote,
  readWslDistroRunningState
} from '../discovery/wsl-background-distro-gate'
import { wslDistroHolderKey } from '../discovery/wsl-distro-holder-record'
import { isWslUserActFor } from '../discovery/wsl-user-act-scope'
import { confirmWslDistroRunsPastDeath } from './wsl-orcad-background-death-check'
import {
  WslDistroConfirmedStoppedError,
  WslDistroUnverifiableConnectError
} from './wsl-orcad-connection-errors'
import { guardTransportCommands } from './wsl-orcad-transport-guard'
import {
  setWslRunningWitnessDemand,
  witnessWslDistroRunning
} from '../execution/wsl-running-witness'

/** The part of a connect stop fence this registry uses. */
export type HeldBackgroundStopFence = {
  assertNotStopped(): void
  onDispose(release: () => void): void
}

const heldBackgroundFences = new Map<string, Set<HeldBackgroundStopFence>>()
// When a held sequence's wsl.exe last died unasked, per distro: `wsl --terminate` kills it before any
// stop note lands, so later background spawns first prove the distro runs. Kept past the fences
// (a retry after an unverifiable read must not deploy into a terminating distro) until a confirm
// proves it runs past that death; a stop note only moves it to the note's time.
const unaskedDeaths = new Map<string, number>()
const confirming = new Map<string, Promise<void>>()
// The death whose last confirm was unverifiable, per distro: its next confirms respect the list's
// failure backoff instead of bypassing it, so dials against a mute WSL refuse fast.
const unverifiedDeaths = new Map<string, number>()
let unsubscribeStopNotes: (() => void) | null = null
// When the latest no-op a live loop answered was sent, per distro (see wsl-running-witness).
const witnessedAt = new Map<string, number>()
const witnessing = new Map<string, { sentAt: number; answer: Promise<boolean> }>()

function refreshDeathsOnStopNotes(): void {
  unsubscribeStopNotes ??= onWslDistroGateNote((note) => {
    // A may-have-stopped note is no proof the distro runs: a running list must still start a
    // confirm window after it, so the mark moves forward, never away. A guest shell's own exit
    // (a closed terminal) says nothing of a stop, so it moves nothing.
    const key = wslDistroHolderKey(note.distro)
    const diedAt = unaskedDeaths.get(key)
    if (note.kind !== 'stopped' || note.shellExit || diedAt === undefined) {
      return
    }
    const notedAt = performance.now()
    unaskedDeaths.set(key, notedAt)
    // The same death, moved: it earns no second bypass of the list's failure backoff.
    if (unverifiedDeaths.get(key) === diedAt) {
      unverifiedDeaths.set(key, notedAt)
    }
  })
}

/** Clears the marks and the stop-note subscription, so the next mark subscribes again. */
export function _resetWslBackgroundStopFencesForTests(): void {
  unaskedDeaths.clear()
  confirming.clear()
  unverifiedDeaths.clear()
  witnessedAt.clear()
  witnessing.clear()
  unsubscribeStopNotes?.()
  unsubscribeStopNotes = null
}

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

// A held fence's spawns prove with a live loop's answer when one is idle: keep one warm meanwhile.
setWslRunningWitnessDemand(isBackgroundFenced)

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

/**
 * A wsl.exe ended though nothing asked it to, while a background sequence holds a fence for
 * `distro`: it may be stopping. Recorded even during a user act or connect, which only exempt checks.
 */
export function noteBackgroundSpawnDiedUnasked(distro: string): void {
  const key = wslDistroHolderKey(distro)
  if (heldBackgroundFences.has(key)) {
    refreshDeathsOnStopNotes()
    unaskedDeaths.set(key, performance.now())
  }
}

/**
 * A stop note that proves nothing (a link or loop into the distro ended, a holder exited): like a
 * wsl.exe dying unasked, the next background spawn first proves the distro runs past it.
 */
export function noteUnprovenWslStop(distro: string): void {
  refreshDeathsOnStopNotes()
  unaskedDeaths.set(wslDistroHolderKey(distro), performance.now())
}

/**
 * Synchronous spawn gates can't read the running list: one refuses while a death awaits its proof.
 * Unverifiable, not stopped: a command's own async proof (`assertRunningPastUnaskedDeaths`) decides.
 */
export function assertNoUnprovenWslStop(distro: string): void {
  if (!exempt(distro) && unaskedDeaths.has(wslDistroHolderKey(distro))) {
    throw new WslDistroUnverifiableConnectError(distro)
  }
}

/** A sync spawn gate for background work: a held fence's proven stop, or a stop not yet proven past. */
export function assertNoBackgroundStopAtSpawn(distro: string): void {
  assertNoHeldBackgroundStop(distro)
  assertNoUnprovenWslStop(distro)
}

/**
 * `assertBackgroundStillRunning`, then a running list probed after `requestedAt`. Why: a stop
 * nothing reported yet (`wsl --terminate` with no Orca wsl.exe in the distro) leaves no note or mark
 * to prove past, and its own notes land after the next spawn. Inside a user act or connect it reads
 * nothing.
 */
export async function proveBackgroundRunningNow(
  distro: string,
  requestedAt = performance.now()
): Promise<void> {
  await assertBackgroundStillRunning(distro)
  await assertListedRunningSince(distro, requestedAt)
}

/**
 * Before a wsl.exe starts for a held background sequence: a running list probed after the spawn
 * was asked for. A probe already shared by another spawn asked for no later passes at once.
 */
export async function proveFencedRunningSince(distro: string, requestedAt: number): Promise<void> {
  if (isBackgroundFenced(distro)) {
    await assertListedRunningSince(distro, requestedAt)
  }
}

/**
 * A live loop's answer to a no-op sent after `requestedAt` proves the distro ran then, as a list
 * probed then would (a terminating distro answers or lists alike; a stopped one does neither), and
 * costs no wsl.exe. Concurrent proofs share one round; only without a live loop does one list.
 */
async function assertListedRunningSince(distro: string, requestedAt: number): Promise<void> {
  if (exempt(distro) || (await witnessedRunningSince(distro, requestedAt))) {
    return
  }
  const state = await readWslDistroRunningState(distro, { startedAfter: requestedAt })
  if (state === 'unverifiable') {
    throw new WslDistroUnverifiableConnectError(distro)
  }
  if (state === 'stopped') {
    noteWslDistroMayHaveStopped(distro, { seen: true })
    throw new WslDistroConfirmedStoppedError(distro)
  }
}

async function witnessedRunningSince(distro: string, requestedAt: number): Promise<boolean> {
  const key = wslDistroHolderKey(distro)
  for (;;) {
    if ((witnessedAt.get(key) ?? -Infinity) >= requestedAt) {
      return true
    }
    const inFlight = witnessing.get(key)
    if (inFlight && inFlight.sentAt >= requestedAt) {
      return inFlight.answer
    }
    if (!inFlight) {
      break
    }
    // Sent before this spawn was asked for, on the loop a new round would need: one round after it.
    await inFlight.answer
  }
  const round = { sentAt: performance.now(), answer: witnessWslDistroRunning(distro) }
  witnessing.set(key, round)
  const answered = await round.answer.finally(() => {
    if (witnessing.get(key) === round) {
      witnessing.delete(key)
    }
  })
  if (answered) {
    witnessedAt.set(key, Math.max(witnessedAt.get(key) ?? -Infinity, round.sentAt))
  }
  return answered
}

/**
 * `assertNoHeldBackgroundStop`, and past an unasked death, a running read that can't boot the
 * distro. Not running trips every held fence (a stop note); unverifiable refuses this spawn only.
 * A death newer than the one an in-flight read checked gets its own read before this passes.
 */
export function assertBackgroundStillRunning(distro: string): Promise<void> {
  return proveRunningPastDeaths(distro, () => isBackgroundFenced(distro))
}

/**
 * The same proof for background work that holds no fence (a liveness read, e.g. the verify after a
 * refused arm): a death marked under a since-released fence still needs a read past it first.
 */
export function assertRunningPastUnaskedDeaths(distro: string): Promise<void> {
  return proveRunningPastDeaths(distro, () => !exempt(distro))
}

async function proveRunningPastDeaths(distro: string, checked: () => boolean): Promise<void> {
  const key = wslDistroHolderKey(distro)
  for (;;) {
    assertNoHeldBackgroundStop(distro)
    const diedAt = unaskedDeaths.get(key)
    if (diedAt === undefined || !checked()) {
      return
    }
    let pending = confirming.get(key)
    if (!pending) {
      const started = confirmRunningPastDeath(distro, key, diedAt)
      pending = started
      confirming.set(key, started)
      void started
        .finally(() => {
          if (confirming.get(key) === started) {
            confirming.delete(key)
          }
        })
        .catch(() => {})
    }
    // A read for an older death settles first; the loop then reads past a newer one, if marked.
    await pending
  }
}

async function confirmRunningPastDeath(distro: string, key: string, diedAt: number): Promise<void> {
  const retryUnverifiable = unverifiedDeaths.get(key) !== diedAt
  const state = await confirmWslDistroRunsPastDeath(distro, diedAt, { retryUnverifiable })
  if (state === 'unverifiable') {
    // No answer is no stop: no note, and the death stays marked for the next spawn's read.
    unverifiedDeaths.set(key, diedAt)
    throw new WslDistroUnverifiableConnectError(distro)
  }
  unverifiedDeaths.delete(key)
  if (state === 'stopped') {
    noteWslDistroMayHaveStopped(distro, { seen: true })
    throw new WslDistroConfirmedStoppedError(distro)
  }
  // A later death keeps its own claim on the next spawn.
  if (unaskedDeaths.get(key) === diedAt) {
    unaskedDeaths.delete(key)
  }
}

/**
 * Reports a command's wsl.exe that exits non-zero or by a signal though the desktop had neither
 * closed it nor ended its stdin when it first showed its death (its output ended, or it exited): a
 * terminate kills it before its stop note lands. Latched then, because the listener's teardown
 * (output end, socket end, the client's close) closes the channel before the exit arrives.
 */
function observeUnaskedDeath(distro: string, channel: RemoteCommandChannel): RemoteCommandChannel {
  let asked = false
  let askedAtDeath: boolean | null = null
  const close = channel.close.bind(channel)
  channel.close = () => {
    asked = true
    close()
  }
  // Our own destroy (an operation abort) asks for the end; a failed write's destroy does not.
  const destroy = channel.destroy.bind(channel)
  channel.destroy = (error?: Error) => {
    asked ||= error === undefined || error.name === 'AbortError'
    return destroy(error)
  }
  const latch = (): boolean => (askedAtDeath ??= asked || channel.writableEnded)
  channel.once('end', latch)
  channel.once('exit', (code: number | null, signal: NodeJS.Signals | null) => {
    if (latch() || (code === 0 && !signal)) {
      return
    }
    noteBackgroundSpawnDiedUnasked(distro)
  })
  return channel
}

/**
 * The loopback listener (and a liveness read) serves user and background work alike: each command
 * checks the background fences held for `distro` right before it starts, and its wsl.exe dying
 * unasked makes the next one prove the distro runs. While a background sequence holds a fence, each
 * wsl.exe also waits for a running list probed after it was asked for. Why that proof at the spawn
 * and no sync gate: the listener's transport is also its connect's deploy transport, which a later
 * user connect must not inherit a refusal on, and its fence's own spawn proof shares the probe.
 */
export function gateTransportOnBackgroundStops<T extends OrcadHostTransport>(
  transport: T,
  distro: string
): T {
  let spawnsProvable = false
  if ('gateSpawns' in transport && typeof transport.gateSpawns === 'function') {
    spawnsProvable = true
    transport.gateSpawns(
      () => {},
      (requestedAt: number) => proveFencedRunningSince(distro, requestedAt)
    )
  }
  return guardTransportCommands(
    transport,
    async () => {
      const requestedAt = performance.now()
      await assertBackgroundStillRunning(distro)
      // A transport that can't prove its own spawns proves here, just before the command's spawn.
      if (!spawnsProvable) {
        await proveFencedRunningSince(distro, requestedAt)
      }
    },
    (channel) => observeUnaskedDeath(distro, channel)
  )
}
