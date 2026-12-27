/**
 * Whether this install's bridge goes offline this run. Launch records the rollout (a QA override, a
 * cached policy, or the code's percent); the install's answer waits for desktop main's store load,
 * where its anonymous id lives, and is decided once. Nothing is offline before then. Offline only
 * ever reaches an install Stage 2 moves for, where Stage 2 can actually move (main runs the move
 * orchestrator, WSL hosts on, automatic moves allowed), and goes off for the run if Stage 2 narrows
 * past it, so a user is never left with the bridge off and no automatic move (main also lifts it
 * while a phone holds those moves or a WSL host can't be set up, wsl-bridge-offline-main-resolve). A backend core that
 * owns the store runs no orchestrator: it takes main's answer, which stays off there. Deciding it
 * never touches a distro.
 */
// COMPAT(desktop-core-owner): neither this rollout nor Stage 2 runs in backend-owner mode
// (ORCA_DESKTOP_CORE_OWNER=backend): no process there runs the move orchestrator, so offline stays
// off. Both must be handed over to the backend before that flip makes it the default.
import { wslMoveAutoMovesBridgeProjects } from '../../../shared/wsl-move/wsl-move-rollout-stage'
import { noteWslBridgeOffline, wslBridgeOffline } from './wsl-bridge-offline'
import type { WslBridgeStaysOnReason } from '#shared/remote-runtime/wsl-hosts/wsl-bridge-hold-reason'
import {
  wslMoveAutoMoveBucket,
  wslMoveAutoMoveNarrowedPast,
  wslMoveAutoMovesBucket
} from './wsl-move-auto-move-policy'

/**
 * `rollout_in` / `rollout_out`: a percent rollout that does or doesn't reach this install.
 * `phone_hold`: it does, but a phone holds Orca's own moves.
 * `setup_hold`: it does, but the WSL host of a distro with bridge projects can't be set up.
 */
export type WslBridgeOfflineState =
  | 'off'
  | 'on'
  | 'rollout_in'
  | 'rollout_out'
  | 'phone_hold'
  | 'setup_hold'

/** `stage2Misses`: the reason to give if Stage 2 doesn't move for this install. */
type LaunchRollout = { percent: number; stage2Misses?: WslBridgeStaysOnReason }

let launchPercent = 0
let pending: LaunchRollout | null = null
let staysOn: WslBridgeStaysOnReason | null = null
let stage2Refusal: (() => WslBridgeStaysOnReason | null) | null = null
let heldBy: 'phone_hold' | 'setup_hold' | null = null

/**
 * `qa`: a prerelease override, taken as is (QA must reach it without Stage 2).
 * `staysOn`: the launch already ruled offline out, for this reason.
 */
export function noteWslBridgeOfflineAtLaunch(
  rollout: { qa: boolean } | { staysOn: WslBridgeStaysOnReason } | LaunchRollout
): void {
  heldBy = null
  stage2Refusal = null
  if ('percent' in rollout) {
    launchPercent = rollout.percent
    pending = rollout
    staysOn = null
    noteWslBridgeOffline(false)
    return
  }
  const on = 'qa' in rollout && rollout.qa
  launchPercent = on ? 100 : 0
  pending = null
  staysOn = 'staysOn' in rollout ? rollout.staysOn : on ? null : 'launch_variable'
  noteWslBridgeOffline(on)
}

/**
 * Once the store has loaded: inside the rollout by the Stage 2 bucket, inside Stage 2, and only
 * where Stage 2 can actually move (no `autoMoveRefusal`: the orchestrator runs here, the WSL hosts
 * setting is on, automatic moves aren't turned off). Decided once: a later store load can't
 * re-decide. Stage 2 is checked here, at resolve, so the answer doesn't depend on when the first
 * read lands: a Stage 2 that isn't moving yet (a policy-decided one waiting for its download)
 * leaves offline off for the run. Offline can only turn off mid-run: if Stage 2 narrows past this
 * install, offline turns off with it and stays off.
 */
export function resolveWslBridgeOfflineForInstall(
  installId: string | undefined,
  autoMoveRefusal: WslBridgeStaysOnReason | null
): void {
  if (pending === null) {
    return
  }
  const { percent, stage2Misses = 'auto_moves_unreached' } = pending
  pending = null
  const bucket = wslMoveAutoMoveBucket(installId)
  // Inside Stage 2 now and on every later use. Stage 2 can still widen once (a download confirms
  // a policy-decided Stage 2); checking it now, and the sticky latch after, keep offline from
  // switching on mid-run.
  const insideStage2 = () => wslMoveAutoMovesBucket(bucket)
  stage2Refusal = () => {
    if (insideStage2()) {
      return null
    }
    return wslMoveAutoMoveNarrowedPast(bucket) ? 'policy_auto_move' : stage2Misses
  }
  // The rollout comes last, so its percent never hides a reason that outlasts it.
  staysOn =
    autoMoveRefusal ??
    stage2Refusal() ??
    (wslMoveAutoMovesBridgeProjects(percent, bucket) ? null : 'rollout_percent')
  noteWslBridgeOffline(staysOn === null, insideStage2)
}

/** The same, reading the store only while the launch left the answer open. */
export function resolveWslBridgeOfflineForStore(
  store: { getSettings(): { telemetry?: { installId?: string } } },
  autoMoveRefusal: () => WslBridgeStaysOnReason | null
): void {
  if (pending !== null) {
    resolveWslBridgeOfflineForInstall(store.getSettings().telemetry?.installId, autoMoveRefusal())
  }
}

/** Online for this run after all: a phone holds the moves that would take the projects along. */
export function holdWslBridgeOnlineForPhone(): void {
  heldBy = 'phone_hold'
  noteWslBridgeOffline(false)
}

/** Online for this run after all: the host its projects would move to can't be set up. */
export function holdWslBridgeOnlineForSetup(): void {
  heldBy = 'setup_hold'
  noteWslBridgeOffline(false)
}

/** A backend core takes main's answer as is: nothing is left for its own store load to decide. */
export function adoptWslBridgeOffline(on: boolean): void {
  pending = null
  stage2Refusal = null
  staysOn = on ? null : 'backend_owner'
  launchPercent = on ? 100 : 0
  noteWslBridgeOffline(on)
}

/** Why the bridge stays on this run; null while offline, held, or not decided yet. */
export function wslBridgeStaysOnReason(): WslBridgeStaysOnReason | null {
  return staysOn ?? stage2Refusal?.() ?? null
}

/** This run's state for the daily snapshot; never the install id or bucket behind it. */
export function wslBridgeOfflineState(): WslBridgeOfflineState {
  if (launchPercent <= 0) {
    return 'off'
  }
  if (heldBy) {
    return heldBy
  }
  const offline = wslBridgeOffline()
  if (launchPercent >= 100 && offline) {
    return 'on'
  }
  return offline ? 'rollout_in' : 'rollout_out'
}
