/**
 * This run's Stage 2 switch, from the remote WSL hosts policy. The cached policy read at launch
 * decides it; a newer download can only turn it off mid-run, never on, so a flip never starts
 * moves under a user who launched with them off.
 */
import { createHash } from 'node:crypto'
import type { WslHostsAutoMove } from '../../../shared/remote-runtime/wsl-hosts/wsl-hosts-policy'
import { wslMoveAutoMovesBridgeProjects } from '../../../shared/wsl-move/wsl-move-rollout-stage'
import type { Store } from '../../persistence/loading-store/store'
import { readInstallId } from '../../telemetry/install-id'

let atLaunch: WslHostsAutoMove = false
// The newest downloaded value this run; null until one arrives.
let live: WslHostsAutoMove | null = null
const listeners = new Set<() => void>()

export function noteWslMoveAutoMoveAtLaunch(rollout: WslHostsAutoMove): void {
  atLaunch = rollout
  live = null
}

export function noteWslMoveAutoMoveLive(rollout: WslHostsAutoMove): void {
  if (live === rollout) {
    return
  }
  live = rollout
  for (const listener of listeners) {
    listener()
  }
}

export function onWslMoveAutoMoveChanged(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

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
  const bucket = wslMoveAutoMoveBucket(installId)
  return (
    wslMoveAutoMovesBridgeProjects(atLaunch, bucket) &&
    (live === null || wslMoveAutoMovesBridgeProjects(live, bucket))
  )
}

/** This install's answer; a percent rollout buckets by the anonymous telemetry install id. */
export function wslMoveAutoMovesBridgeProjectsFor(store: Store): boolean {
  return wslMoveAutoMovesBridgeProjectsForInstall(readInstallId(store))
}
