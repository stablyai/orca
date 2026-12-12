import { useAppStore } from '@/store'
import { selectWslHostsConnect } from './wsl-host-connect-gate'
import { isWslHostsSettingOn } from '../../../../../shared/remote-runtime/wsl-hosts/wsl-hosts-setting'

/** Preload exposes WSL-host APIs only when this desktop launch supports them. */
export function wslHostsAvailable(): boolean {
  return typeof window !== 'undefined' && window.api?.runtimeEnvironments?.wslHosts !== undefined
}

/** True once main reported that this build lacks the files WSL hosts deploy from. */
export function useWslHostServerFilesMissing(): boolean {
  return useAppStore((s) => s.wslHostServerFiles === 'missing')
}

export { selectWslHostsConnect, selectWslHostsServing } from './wsl-host-connect-gate'

/**
 * Available, and saved hosts connect: the setting is on, or (bridge still online) saved hosts keep
 * serving with it off. Once the bridge is offline, off disables every Connect, as main refuses it.
 */
export function useWslHostsEnabled(): boolean {
  const connects = useAppStore(selectWslHostsConnect)
  return connects && wslHostsAvailable()
}

/** Available, and the user's WSL hosts setting is on. */
export function useWslHostsSettingOn(): boolean {
  const settingOn = useAppStore((s) => isWslHostsSettingOn(s.settings))
  return settingOn && wslHostsAvailable()
}

/** The setting on, and not serve-only: the entry points that add a host or move a project. */
export function useWslHostsAcceptNewWork(): boolean {
  const accepts = useAppStore((s) => s.wslHostsAcceptNewWork)
  return useWslHostsSettingOn() && accepts
}

/** Serve-only: saved hosts work, but adding hosts and moving projects is paused. */
export function useWslHostsPaused(): boolean {
  const paused = useAppStore((s) => s.wslHostsNewWorkPaused)
  return paused && wslHostsAvailable()
}

export function openWslHostsSetting(): void {
  const { openSettingsPage, openSettingsTarget } = useAppStore.getState()
  openSettingsPage()
  openSettingsTarget({ pane: 'servers', repoId: null, sectionId: 'wsl-hosts' })
}
