import { useEffect, useRef } from 'react'
import { toast } from 'sonner'
import {
  MAX_CUSTOM_CLI_AGENTS,
  type CustomCliAgentConfig
} from '#shared/agent-launch/custom-cli-agents'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { refreshHostAgentLaunchPreferences } from '@/runtime/agent-launch-settings/host-agent-launch-preferences-resource'
import { getRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import {
  getHostSettingUpdateFailedMessage,
  useHostSetting,
  useSettingsHostLabel
} from '../host-scope/use-host-setting'

const EMPTY_CUSTOM_CLI_AGENTS: CustomCliAgentConfig[] = []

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
  const pairingRevision = environmentId ? getRuntimeEnvironmentRevision(environmentId) : undefined
  const ownerKey = environmentId ? `env:${environmentId}@${pairingRevision ?? ''}` : 'local'

  const { setting, update } = useHostSetting({
    owner: hostScope.target,
    settingKey: 'customCliAgents',
    localSettings: settings,
    updateLocalSettings: updateSettings,
    updateFailedMessage: getHostSettingUpdateFailedMessage(hostLabel, t)
  })

  const agents = setting.state === 'ready' ? setting.value : EMPTY_CUSTOM_CLI_AGENTS
  const agentsByOwnerRef = useRef(new Map<string, CustomCliAgentConfig[]>())
  const writeChainByOwnerRef = useRef(new Map<string, Promise<void>>())
  useEffect(() => {
    if (setting.state === 'ready') {
      agentsByOwnerRef.current.set(ownerKey, setting.value)
    }
  }, [ownerKey, setting])
  const atLimit = agents.length >= MAX_CUSTOM_CLI_AGENTS

  const refreshDetection = (targetEnvironmentId: string | null): void => {
    if (targetEnvironmentId) {
      refreshHostAgentLaunchPreferences(targetEnvironmentId)
      return
    }
    void useAppStore.getState().refreshDetectedAgents(undefined, { userInitiated: true })
  }

  const enqueueOwnerMutation = (
    mutate: (current: CustomCliAgentConfig[]) => CustomCliAgentConfig[]
  ): Promise<boolean> => {
    const capturedOwnerKey = ownerKey
    // Null until this host's list was read: saving replaces the whole list.
    const capturedLoaded = setting.state === 'ready' ? setting.value : null
    const capturedUpdate = update
    const capturedEnvironmentId = environmentId
    const previous = writeChainByOwnerRef.current.get(capturedOwnerKey) ?? Promise.resolve()
    const run = previous.then(async () => {
      if (!capturedLoaded) {
        return false
      }
      const current = agentsByOwnerRef.current.get(capturedOwnerKey) ?? capturedLoaded
      const next = mutate(current)
      const persisted = await capturedUpdate(next)
      if (!persisted) {
        return false
      }
      agentsByOwnerRef.current.set(capturedOwnerKey, next)
      refreshDetection(capturedEnvironmentId)
      return true
    })
    writeChainByOwnerRef.current.set(
      capturedOwnerKey,
      run.then(
        () => undefined,
        () => undefined
      )
    )
    return run
  }

  const saveAgent = async (saved: CustomCliAgentConfig): Promise<void> => {
    const persisted = await enqueueOwnerMutation((current) => {
      const exists = current.some((item) => item.id === saved.id)
      return exists
        ? current.map((item) => (item.id === saved.id ? saved : item))
        : [...current, saved]
    })
    if (!persisted) {
      throw new Error(getHostSettingUpdateFailedMessage(hostLabel, t))
    }
  }

  const removeAgent = async (agent: CustomCliAgentConfig): Promise<void> => {
    try {
      const persisted = await enqueueOwnerMutation((current) =>
        current.filter((item) => item.id !== agent.id)
      )
      if (!persisted) {
        return
      }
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
