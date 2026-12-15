// Desktop main's store load decides the bridge offline rollout for this install. Only a desktop
// main runs the move orchestrator, so a serve launch never goes offline; nor does an install whose
// automatic moves are off (the WSL hosts setting, or ORCA_WSL_MOVE_AUTO=0).
// The WSL hosts setting is read once, at this load: turning it off mid-run doesn't re-decide offline
// (hosts disconnect while offline, as before); the next launch decides again.
import { resolveWslBridgeOfflineForStore } from './wsl-bridge-offline-rollout'
import { wslMoveAutoStartsEnabled } from './wsl-host-gate'
import type { WslHostsSetting } from '../../../shared/remote-runtime/wsl-hosts/wsl-hosts-setting'

export function resolveMainWslBridgeOffline(
  store: { getSettings(): WslHostsSetting & { telemetry?: { installId?: string } } },
  isServeMode: boolean
): void {
  resolveWslBridgeOfflineForStore(
    store,
    () => !isServeMode && wslMoveAutoStartsEnabled(store.getSettings())
  )
}
