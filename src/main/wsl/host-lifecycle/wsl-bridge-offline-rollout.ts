/**
 * Whether this install's bridge goes offline this run: always, unless a policy keeps it on, where
 * Stage 2 can move its projects (main runs the move orchestrator, WSL hosts on, automatic moves
 * allowed). The answer waits for desktop main's store load, where the setting and the install id
 * live, and is decided once; nothing is offline before then. It goes off for the run if Stage 2
 * narrows past this install, so a user is never left with the bridge off and no automatic move (main
 * also lifts it while a phone holds those moves or a WSL host can't be set up,
 * wsl-bridge-offline-main-resolve). A backend core that owns the store runs no orchestrator: it
 * takes main's answer, which stays off there. Deciding it never touches a distro.
 */
// COMPAT(desktop-core-owner): neither this nor Stage 2 runs in backend-owner mode
// (ORCA_DESKTOP_CORE_OWNER=backend): no process there runs the move orchestrator, so offline stays
// off. Both must be handed over to the backend before that flip makes it the default.
import { noteWslBridgeOffline, wslBridgeOffline } from './wsl-bridge-offline'
import { wslMoveAutoMoveBucket, wslMoveAutoMovesBucket } from './wsl-move-auto-move-policy'

/**
 * `phone_hold`: it would be offline, but a phone holds Orca's own moves.
 * `setup_hold`: likewise, but the WSL host of a distro with bridge projects can't be set up.
 * Older builds, which staged it by percent, also report `rollout_in` and `rollout_out`.
 */
export type WslBridgeOfflineState = 'off' | 'on' | 'phone_hold' | 'setup_hold'

let pending = false
let heldBy: 'phone_hold' | 'setup_hold' | null = null

/** `qa`: a prerelease override, taken as is (QA must reach it without Stage 2). */
export function noteWslBridgeOfflineAtLaunch(launch: { qa: boolean } | { allowed: boolean }): void {
  heldBy = null
  pending = 'allowed' in launch && launch.allowed
  noteWslBridgeOffline('qa' in launch && launch.qa)
}

/**
 * Once the store has loaded: inside Stage 2, and only where it can actually move
 * (`autoMoveEnabled`: the orchestrator runs here, the WSL hosts setting is on, automatic moves
 * aren't turned off). Decided once: a later store load can't re-decide. Stage 2 is checked here, at resolve, so the answer doesn't depend on when the first
 * read lands: a Stage 2 that isn't moving yet (a policy-decided one waiting for its download)
 * leaves offline off for the run. Offline can only turn off mid-run: if Stage 2 narrows past this
 * install, offline turns off with it and stays off.
 */
export function resolveWslBridgeOfflineForInstall(
  installId: string | undefined,
  autoMoveEnabled: boolean
): void {
  if (!pending) {
    return
  }
  pending = false
  const bucket = wslMoveAutoMoveBucket(installId)
  // Inside Stage 2 now and on every later use. Stage 2 can still widen once (a download confirms
  // a policy-decided Stage 2); checking it now, and the sticky latch after, keep offline from
  // switching on mid-run.
  const insideStage2 = () => wslMoveAutoMovesBucket(bucket)
  noteWslBridgeOffline(autoMoveEnabled && insideStage2(), insideStage2)
}

/** The same, reading the store only while the launch waits for it. */
export function resolveWslBridgeOfflineForStore(
  store: { getSettings(): { telemetry?: { installId?: string } } },
  autoMoveEnabled: () => boolean
): void {
  if (pending) {
    resolveWslBridgeOfflineForInstall(store.getSettings().telemetry?.installId, autoMoveEnabled())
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
  pending = false
  noteWslBridgeOffline(on)
}

/** This run's state for the daily snapshot; never the install id or bucket behind it. */
export function wslBridgeOfflineState(): WslBridgeOfflineState {
  return heldBy ?? (wslBridgeOffline() ? 'on' : 'off')
}
