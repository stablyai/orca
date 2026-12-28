import { toast } from 'sonner'
import {
  MAX_CUSTOM_CLI_AGENTS,
  type CustomCliAgentConfig
} from '#shared/agent-launch/custom-cli-agents'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { refreshHostAgentLaunchPreferences } from '@/runtime/agent-launch-settings/host-agent-launch-preferences-resource'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import {
  getHostSettingUpdateFailedMessage,
  useHostSetting,
  useSettingsHostLabel
} from '../host-scope/use-host-setting'

export function useCustomCliAgentsController({
  settings,
  updateSettings,
  hostScope
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
  hostScope: SettingsHostScope
}) {
  const t = useTranslate()
  const hostLabel = useSettingsHostLabel(hostScope.target)
  const environmentId =
    hostScope.target.kind === 'environment' ? hostScope.target.environmentId : null

  const { setting, update } = useHostSetting({
    owner: hostScope.target,
    settingKey: 'customCliAgents',
    localSettings: settings,
    updateLocalSettings: updateSettings,
    updateFailedMessage: getHostSettingUpdateFailedMessage(hostLabel, t)
  })

  const agents = setting.state === 'ready' ? setting.value : []
  const atLimit = agents.length >= MAX_CUSTOM_CLI_AGENTS

  const refreshDetection = (): void => {
    if (environmentId) {
      refreshHostAgentLaunchPreferences(environmentId)
      return
    }
    void useAppStore.getState().refreshDetectedAgents(undefined, { userInitiated: true })
  }

  const saveAgent = async (saved: CustomCliAgentConfig): Promise<void> => {
    const exists = agents.some((item) => item.id === saved.id)
    const next = exists
      ? agents.map((item) => (item.id === saved.id ? saved : item))
      : [...agents, saved]
    await update(next)
    refreshDetection()
  }

  const removeAgent = async (agent: CustomCliAgentConfig): Promise<void> => {
    try {
      await update(agents.filter((item) => item.id !== agent.id))
      refreshDetection()
      toast.success(t('settings.chat.customCli.removed', 'Removed {{name}}', { name: agent.name }))
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : t('settings.chat.customCli.removeFailed', 'Failed to remove {{name}}', {
              name: agent.name
            })
      )
    }
  }

  return {
    target: hostScope.target,
    hostLabel,
    setting,
    agents,
    atLimit,
    saveAgent,
    removeAgent
  }
}

export type CustomCliAgentsController = ReturnType<typeof useCustomCliAgentsController>
