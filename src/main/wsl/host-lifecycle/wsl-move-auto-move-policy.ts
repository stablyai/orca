/**
 * This run's Stage 2 switch. It ships in code (WSL_MOVE_STAGE2_DEFAULT_ROLLOUT_PERCENT), which
 * needs no download: the kill switch is a patch release that sets it to 0. A cached WSL hosts
 * policy that names Stage 2 (none is published any more) still decides it instead, and then the
 * rules below hold. The cached policy read at launch caps it; nothing moves on its own until a
 * download this run confirms it, so a cache that went stale while Orca was closed, or a launch
 * racing a kill switch publish, never starts a move. A failed download proves nothing: the run
 * waits for the next one (every few hours) and stays off meanwhile, which is stricter than
 * trusting a cache younger than some age. The cache can't date itself anyway: an equal revision
 * never rewrites it. A download can only narrow the switch mid-run, never widen it (the code's
 * rollout included), and an unreadable download narrows it to off: a kill switch published with
 * a typo still stops moves. Once off it stays off until the next launch.
 */
import { createHash } from 'node:crypto'
import type { WslHostsAutoMove } from '../../../shared/remote-runtime/wsl-hosts/wsl-hosts-policy'
import { wslMoveAutoMovesBridgeProjects } from '../../../shared/wsl-move/wsl-move-rollout-stage'
import type { Store } from '../../persistence/loading-store/store'
import { readInstallId } from '../../telemetry/install-id'
import { createListenerSet } from '../../../shared/collections/listener-set'

let atLaunch: WslHostsAutoMove = false
// The narrowest percent any download allowed this run (a latch: a later "on" never widens it).
// Not reset at launch, so a download that lands before the gate config still counts.
let liveCap: number | null = null
// Whether a download this run succeeded; like the cap, never reset at launch.
let confirmed = false
const listeners = createListenerSet()

function percentOf(rollout: WslHostsAutoMove): number {
  return typeof rollout === 'number' ? rollout : rollout ? 100 : 0
}

/** `fromCode`: the code's own rollout, which no download confirms; a policy's waits for one. */
export function noteWslMoveAutoMoveAtLaunch(rollout: WslHostsAutoMove, fromCode = false): void {
  atLaunch = rollout
  if (fromCode) {
    confirmed = true
  }
}

export function resolvedWslMoveAutoMove() {
  return { atLaunch: percentOf(atLaunch), confirmed, liveCap }
}

function narrowTo(percent: number): void {
  const cap = Math.min(liveCap ?? 100, percent)
  const wasConfirmed = confirmed
  confirmed = true
  if (cap === liveCap && wasConfirmed) {
    return
  }
  liveCap = cap
  listeners.notify()
}

/** A download this run succeeded, with the policy now in force (the newer of it and the cache). */
export function noteWslMoveAutoMoveLive(rollout: WslHostsAutoMove): void {
  narrowTo(percentOf(rollout))
}

/** A download failed: an unreadable one turns this run off; an unreachable one changes nothing. */
export function noteWslMoveAutoMoveDownloadFailed(reason: 'unavailable' | 'rejected'): void {
  if (reason === 'rejected') {
    narrowTo(0)
  }
}

export function resetWslMoveAutoMoveForTests(): void {
  atLaunch = false
  liveCap = null
  confirmed = false
}

export const onWslMoveAutoMoveChanged = listeners.subscribe

/** Stable per install, so a percent rollout keeps the same installs as it widens. */
export function wslMoveAutoMoveBucket(installId: string | undefined): number | null {
  if (!installId) {
    return null
  }
  return (
    createHash('sha256').update(`wsl-move-auto-move:${installId}`).digest().readUInt32BE(0) % 100
  )
}

export function wslMoveAutoMovesBridgeProjectsForInstall(installId: string | undefined): boolean {
  return wslMoveAutoMovesBucket(wslMoveAutoMoveBucket(installId))
}

/** The same, from a bucket already worked out: cheap enough to ask on every use. */
export function wslMoveAutoMovesBucket(bucket: number | null): boolean {
  return (
    confirmed &&
    wslMoveAutoMovesBridgeProjects(atLaunch, bucket) &&
    (liveCap === null || wslMoveAutoMovesBridgeProjects(liveCap, bucket))
  )
}

/** Whether a policy downloaded this run, not the launch, is what leaves this install out. */
export function wslMoveAutoMoveNarrowedPast(bucket: number | null): boolean {
  return (
    liveCap !== null &&
    wslMoveAutoMovesBridgeProjects(atLaunch, bucket) &&
    !wslMoveAutoMovesBridgeProjects(liveCap, bucket)
  )
}

/** The percent this run allows after any live narrowing: 0 is off (or unconfirmed), 100 everyone. */
export function wslMoveAutoMoveEffectivePercent(): number {
  return confirmed ? Math.min(percentOf(atLaunch), liveCap ?? 100) : 0
}

/** This install's answer; a percent rollout buckets by the anonymous telemetry install id. */
export function wslMoveAutoMovesBridgeProjectsFor(store: Store): boolean {
  return wslMoveAutoMovesBridgeProjectsForInstall(readInstallId(store))
}
