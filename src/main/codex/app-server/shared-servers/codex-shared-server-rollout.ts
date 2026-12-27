import {
  resolveSharedCodexServersPreference,
  type SharedCodexServersSettings
} from '../../../../shared/native-chat/settings/native-chat-shared-codex-servers'
import {
  cachedRolloutConfig,
  loadCachedRolloutConfig,
  resolveRolloutFlag
} from '../../../updater/rollout/rollout-flags'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'

let rolloutDefault = false
let launchRollout: Promise<void> | undefined

export function initializeSharedCodexServerRollout(
  appVersion: string,
  installId: string | null
): Promise<void> {
  if (process.platform === 'win32') {
    return Promise.resolve()
  }
  launchRollout ??= loadCachedRolloutConfig().then(() => {
    rolloutDefault = resolveRolloutFlag('shared-codex-servers', {
      config: cachedRolloutConfig(),
      appVersion,
      installId
    })
  })
  return launchRollout
}

export function sharedCodexServersEnabled(settings: SharedCodexServersSettings): boolean {
  return resolveSharedCodexServersPreference(settings, rolloutDefault)
}

export function withEffectiveSharedCodexServersSetting(settings: GlobalSettings): GlobalSettings {
  const enabled = sharedCodexServersEnabled(settings)
  return settings.experimentalSharedCodexServers === enabled
    ? settings
    : { ...settings, experimentalSharedCodexServers: enabled }
}
