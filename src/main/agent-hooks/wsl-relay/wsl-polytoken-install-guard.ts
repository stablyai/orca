import type { AgentHookInstallStatus } from '#shared/agent-hook-listener/configuration/agent-hook-types'
import { isAgentStatusHooksEnabledForAgent } from '#shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { polytokenLaunchRoots } from '../../polytoken/polytoken-launch-roots'
import { polytokenProfileFiles } from '../../polytoken/polytoken-profile-files'
import type { ManagedHookDetectionSettings } from '../installation/managed-hook-detection-commands'

export function wslPolytokenSettingsKey(settings: ManagedHookDetectionSettings): string | null {
  return settings && isAgentStatusHooksEnabledForAgent(settings, 'polytoken')
    ? JSON.stringify(polytokenLaunchRoots(settings))
    : null
}

export function createWslPolytokenInstallGuard(options: {
  settings: ManagedHookDetectionSettings
  getSettings?: () => ManagedHookDetectionSettings
  polytokenProfiles?: Set<string>
  onPolytokenCancelled?: () => void
  onLaunchProfile?: (profile: string) => void
  distro: string
  warn: (message: string) => void
}) {
  const key = wslPolytokenSettingsKey(options.settings)
  const allowed = key !== null && options.polytokenProfiles !== undefined
  let cancelled = false
  const canInstall = (): boolean => {
    if (!allowed || cancelled) {
      return false
    }
    const live = options.getSettings ? options.getSettings() : options.settings
    if (wslPolytokenSettingsKey(live) !== key) {
      cancelled = true
      options.onPolytokenCancelled?.()
      return false
    }
    return true
  }
  const finish = (results: readonly AgentHookInstallStatus[]): void => {
    const polytoken = results.find((r) => r.agent === 'polytoken')
    if (polytoken?.state === 'installed' && canInstall()) {
      const id = polytokenProfileFiles(polytoken.configPath).id
      options.polytokenProfiles?.add(id)
      options.onLaunchProfile?.(id)
    }
    if (polytoken?.state === 'skipped') {
      options.onPolytokenCancelled?.()
    }
    if (polytoken?.state === 'error' && polytoken.detail) {
      options.warn(
        `[agent-hooks] WSL Polytoken hook install for '${options.distro}': ${polytoken.detail}`
      )
    }
  }
  return { allowed, canInstall, finish }
}
