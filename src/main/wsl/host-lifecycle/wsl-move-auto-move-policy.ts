/**
 * This run's Stage 2 switch, from the remote WSL hosts policy. The cached policy read at launch
 * decides it; a download can only narrow it mid-run, never widen it, and once off it stays off
 * until the next launch, so a flip-flopping policy never restarts moves mid-run.
 */
import { createHash } from 'node:crypto'
import type { WslHostsAutoMove } from '../../../shared/remote-runtime/wsl-hosts/wsl-hosts-policy'
import { wslMoveAutoMovesBridgeProjects } from '../../../shared/wsl-move/wsl-move-rollout-stage'
import type { Store } from '../../persistence/loading-store/store'
import { readInstallId } from '../../telemetry/install-id'

let atLaunch: WslHostsAutoMove = false
// The narrowest percent any download allowed this run (a latch: a later "on" never widens it).
// Not reset at launch, so a download that lands before the gate config still counts.
let liveCap: number | null = null
const listeners = new Set<() => void>()

function percentOf(rollout: WslHostsAutoMove): number {
  return typeof rollout === 'number' ? rollout : rollout ? 100 : 0
}

export function noteWslMoveAutoMoveAtLaunch(rollout: WslHostsAutoMove): void {
  atLaunch = rollout
}

export function noteWslMoveAutoMoveLive(rollout: WslHostsAutoMove): void {
  const cap = Math.min(liveCap ?? 100, percentOf(rollout))
  if (cap === liveCap) {
    return
  }
  liveCap = cap
  for (const listener of listeners) {
    listener()
  }
}

export function resetWslMoveAutoMoveForTests(): void {
  atLaunch = false
  liveCap = null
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
    (liveCap === null || wslMoveAutoMovesBridgeProjects(liveCap, bucket))
  )
}

/** The percent this run allows after any live narrowing: 0 is off, 100 everyone. */
export function wslMoveAutoMoveEffectivePercent(): number {
  return Math.min(percentOf(atLaunch), liveCap ?? 100)
}

/** This install's answer; a percent rollout buckets by the anonymous telemetry install id. */
export function wslMoveAutoMovesBridgeProjectsFor(store: Store): boolean {
  return wslMoveAutoMovesBridgeProjectsForInstall(readInstallId(store))
}
