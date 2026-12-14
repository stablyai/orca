/**
 * Whether this install's bridge goes offline this run. Launch records the rollout (a QA override, a
 * cached policy, or the code's percent); the install's answer waits for the store, where its
 * anonymous id lives. Nothing is offline before then: no project roots are known, so nothing is
 * covered either way. Offline only ever reaches an install Stage 2 moves for, so a user is never
 * left with the bridge off and no automatic move. Deciding it never touches a distro (E9).
 */
import { wslMoveAutoMovesBridgeProjects } from '../../../shared/wsl-move/wsl-move-rollout-stage'
import { noteWslBridgeOffline, wslBridgeOffline } from './wsl-bridge-offline'
import {
  wslMoveAutoMoveBucket,
  wslMoveAutoMovesBridgeProjectsForInstall
} from './wsl-move-auto-move-policy'

/** `rollout_in` / `rollout_out`: a percent rollout that does or doesn't reach this install. */
export type WslBridgeOfflineState = 'off' | 'on' | 'rollout_in' | 'rollout_out'

let launchPercent = 0
let pendingPercent: number | null = null

/** `qa`: a prerelease override, taken as is (QA must reach it without Stage 2). */
export function noteWslBridgeOfflineAtLaunch(rollout: { qa: boolean } | { percent: number }): void {
  if ('qa' in rollout) {
    launchPercent = rollout.qa ? 100 : 0
    pendingPercent = null
    noteWslBridgeOffline(rollout.qa)
    return
  }
  launchPercent = rollout.percent
  pendingPercent = rollout.percent > 0 ? rollout.percent : null
  noteWslBridgeOffline(false)
}

/** Once the store has loaded: inside the rollout by the Stage 2 bucket, and inside Stage 2. */
export function resolveWslBridgeOfflineForInstall(installId: string | undefined): void {
  if (pendingPercent === null) {
    return
  }
  const percent = pendingPercent
  pendingPercent = null
  noteWslBridgeOffline(
    wslMoveAutoMovesBridgeProjects(percent, wslMoveAutoMoveBucket(installId)) &&
      wslMoveAutoMovesBridgeProjectsForInstall(installId)
  )
}

/** The same, reading the id only while a rollout waits for it: a backend core that adopted
 *  main's answer has none waiting, so its store's settings are never read here. */
export function resolveWslBridgeOfflineForStore(store: {
  getSettings(): { telemetry?: { installId?: string } }
}): void {
  if (pendingPercent !== null) {
    resolveWslBridgeOfflineForInstall(store.getSettings().telemetry?.installId)
  }
}

/** This run's state for the daily snapshot; never the install id or bucket behind it. */
export function wslBridgeOfflineState(): WslBridgeOfflineState {
  if (launchPercent <= 0) {
    return 'off'
  }
  const offline = wslBridgeOffline()
  if (launchPercent >= 100 && offline) {
    return 'on'
  }
  return offline ? 'rollout_in' : 'rollout_out'
}

export function resetWslBridgeOfflineRolloutForTests(): void {
  launchPercent = 0
  pendingPercent = null
}
