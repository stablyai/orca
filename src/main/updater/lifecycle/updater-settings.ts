import { app } from 'electron'
import type { AutomaticUpdateMode } from '../../../shared/updater/automatic-update-mode'
import type { ReleaseChannel } from '../../../shared/updater/release-channel'
import type { UpdateCheckOptions } from '../../../shared/updater/update-status-types'
import {
  isTeamUpdatesDisabled,
  requiredMinimumVersion,
  type TeamUpdatePolicy
} from '../releases/updater-release-policy'
import { hasServeUpdateSupervisor } from '../serve-update-handoff'
import type { UpdateInstallMode } from './updater-state'
import type { UpdateCheckVariant } from './updater-types'

export type UpdaterSettingsSource = {
  getLastUpdateCheckAt?: () => number | null
  setLastUpdateCheckAt?: (timestamp: number | null) => void
  getReleaseChannelOverride?: () => ReleaseChannel | null
  getTeamUpdatePolicy?: () => TeamUpdatePolicy | undefined
  getUpdateDelayDays?: () => number
  getAutomaticUpdateMode?: () => AutomaticUpdateMode
  getAutomaticUpdates?: () => boolean
  getAutoRestartAfterUpdateWhenIdle?: () => boolean
  areAutomaticUpdatesKnown?: () => boolean
  installMode?: UpdateInstallMode
}

export function resolveUpdateInstallMode(isServeMode: boolean): UpdateInstallMode {
  if (!isServeMode) {
    return 'interactive'
  }
  return hasServeUpdateSupervisor() ? 'supervised-headless-serve' : 'unsupported-headless-serve'
}

/** What this device and its team ask of updates, read fresh on every use. */
export class UpdaterSettings {
  private source: UpdaterSettingsSource = {}

  connect(source: UpdaterSettingsSource): void {
    this.source = source
  }

  get installMode(): UpdateInstallMode {
    return this.source.installMode ?? 'interactive'
  }

  get updateDelayDays(): (() => number) | null {
    return this.source.getUpdateDelayDays ?? null
  }

  teamPolicy(): TeamUpdatePolicy | undefined {
    return this.source.getTeamUpdatePolicy?.()
  }

  memberChannel(): ReleaseChannel | null {
    return this.source.getReleaseChannelOverride?.() ?? null
  }

  lastCheckAt(): number | null {
    return this.source.getLastUpdateCheckAt?.() ?? null
  }

  saveLastCheckAt(): void {
    this.source.setLastUpdateCheckAt?.(Date.now())
  }

  clearLastCheckAt(): void {
    this.source.setLastUpdateCheckAt?.(null)
  }

  isTeamUpdatesDisabled(): boolean {
    return isTeamUpdatesDisabled(this.teamPolicy(), app.getVersion())
  }

  areAutomaticUpdatesKnown(): boolean {
    return this.source.areAutomaticUpdatesKnown?.() ?? true
  }

  areBackgroundChecksEnabled(): boolean {
    return this.effectiveMode() !== 'off'
  }

  isAutomaticDownloadAndInstallEnabled(): boolean {
    return this.effectiveMode() === 'auto'
  }

  isAutoRestartWhenIdleEnabled(): boolean {
    return (
      this.installMode === 'interactive' &&
      this.isAutomaticDownloadAndInstallEnabled() &&
      this.source.getAutoRestartAfterUpdateWhenIdle?.() === true
    )
  }

  checkVariant(options?: UpdateCheckOptions): UpdateCheckVariant {
    const teamChannel = this.teamPolicy()?.updateChannel
    if (teamChannel) {
      return teamChannel === 'rc' ? 'prerelease' : 'default'
    }
    if (options?.includePerfPrerelease) {
      return 'perf'
    }
    if (options?.includePrerelease) {
      return 'prerelease'
    }
    // Persisted RC preference applies to routine checks; dev channels still require explicit tags.
    if (this.memberChannel() === 'rc') {
      return 'prerelease'
    }
    return 'default'
  }

  private effectiveMode(): AutomaticUpdateMode {
    const team = this.teamPolicy()
    const currentVersion = app.getVersion()
    if (isTeamUpdatesDisabled(team, currentVersion) || !this.areAutomaticUpdatesKnown()) {
      return 'off'
    }
    const localMode =
      this.source.getAutomaticUpdateMode?.() ??
      (this.source.getAutomaticUpdates?.() === false ? 'notify' : 'auto')
    if (
      localMode === 'off' &&
      (team?.forceUpdates === true || requiredMinimumVersion(team, currentVersion) !== undefined)
    ) {
      return 'notify'
    }
    return localMode
  }
}
