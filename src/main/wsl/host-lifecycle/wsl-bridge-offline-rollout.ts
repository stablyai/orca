/**
 * The bridge's end state is unconditional on Windows: every launch notes it, whatever the WSL hosts
 * setting, a policy, the internal gate, serve mode or automatic moves say. A backend core takes
 * main's answer. Deciding it never touches a distro.
 */
import { noteWslBridgeOffline, wslBridgeOffline } from './wsl-bridge-offline'

/** Older builds, which staged it by percent and could hold it, also report `rollout_*` and `*_hold`. */
export type WslBridgeOfflineState = 'off' | 'on'

export function noteWslBridgeOfflineAtLaunch(): void {
  noteWslBridgeOffline(true)
}

/** A backend core takes main's answer as is. */
export function adoptWslBridgeOffline(on: boolean): void {
  noteWslBridgeOffline(on)
}

/** This run's state for the daily snapshot. */
export function wslBridgeOfflineState(): WslBridgeOfflineState {
  return wslBridgeOffline() ? 'on' : 'off'
}
