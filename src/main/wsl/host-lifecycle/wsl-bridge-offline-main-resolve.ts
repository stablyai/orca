// Desktop main's store load decides the bridge offline rollout for this install. Only a desktop
// main runs the move orchestrator, so a serve launch never goes offline; nor does an install whose
// automatic moves are off (the WSL hosts setting, or ORCA_WSL_MOVE_AUTO=0).
// The WSL hosts setting is read once, at this load: turning it off mid-run doesn't re-decide offline
// (hosts disconnect while offline, as before); the next launch decides again.
// Nor does it go offline while a phone holds Orca's own moves, or the last setup of a WSL host its
// projects would move to failed: nothing would move them.
import { wslBridgeOffline } from './wsl-bridge-offline'
import {
  holdWslBridgeOnlineForPhone,
  holdWslBridgeOnlineForSetup,
  resolveWslBridgeOfflineForStore
} from './wsl-bridge-offline-rollout'
import { wslMoveAutoStartsRefusal } from './wsl-host-gate'
import type { WslHostsSetting } from '../../../shared/remote-runtime/wsl-hosts/wsl-hosts-setting'

export type MainWslBridgeOfflineLaunch = {
  serveMode: boolean
  /** Whether a phone holds Orca's own moves; asked only when this launch would go offline. */
  phoneHoldsMoves: () => Promise<boolean>
  /** Whether a distro with bridge projects last failed to set up its host; asked likewise. */
  hostSetupFailed: () => Promise<boolean>
}

export async function resolveMainWslBridgeOffline(
  store: { getSettings(): WslHostsSetting & { telemetry?: { installId?: string } } },
  launch: MainWslBridgeOfflineLaunch
): Promise<void> {
  resolveWslBridgeOfflineForStore(store, () =>
    launch.serveMode ? 'server_mode' : wslMoveAutoStartsRefusal(store.getSettings())
  )
  // Asked for a QA override too, so QA can reach the hold.
  if (wslBridgeOffline() && (await launch.phoneHoldsMoves())) {
    holdWslBridgeOnlineForPhone()
  }
  if (wslBridgeOffline() && (await launch.hostSetupFailed())) {
    holdWslBridgeOnlineForSetup()
  }
}
