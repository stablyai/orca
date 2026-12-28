import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { AcpRegistryCatalogEntry } from '#shared/acp/acp-registry-types'
import { CUSTOM_ACP_AGENT_LIMIT, type CustomAcpAgentConfig } from '#shared/acp/custom-acp-agents'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import { STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import {
  installAcpRegistryAgent,
  readAcpRegistryCatalog,
  removeAcpRegistryRuntime
} from '@/runtime/native-chat/agent-catalogs/acp-registry-client'
import {
  refreshHostStructuredAgents,
  refreshLocalHostStructuredAgents
} from '@/runtime/native-chat/agent-catalogs/host-structured-agents'
import { useHostStructuredAgentAvailability } from '@/runtime/native-chat/agent-catalogs/use-host-structured-agent-availability'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { lastVerifiedRuntimeStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import { getRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import {
  getHostSettingUpdateFailedMessage,
  useHostSetting,
  useSettingsHostLabel
} from '../host-scope/use-host-setting'

const EMPTY_CUSTOM_ACP_AGENTS: CustomAcpAgentConfig[] = []

export function useCustomAcpAgentsController({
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
  const executionHostId = environmentId
    ? toRuntimeExecutionHostId(environmentId)
    : LOCAL_EXECUTION_HOST_ID
  const hostStatus = useRuntimeHostStatusSelector(environmentId, (entry) => entry)
  const verified = environmentId ? lastVerifiedRuntimeStatus(hostStatus) : undefined
  const runtimeId = environmentId ? (verified?.runtimeId ?? undefined) : null
  const pairingRevision = environmentId ? getRuntimeEnvironmentRevision(environmentId) : undefined

  const { setting, update } = useHostSetting({
    owner: hostScope.target,
    settingKey: 'customAcpAgents',
    localSettings: settings,
    updateLocalSettings: updateSettings,
    updateFailedMessage: getHostSettingUpdateFailedMessage(hostLabel, t)
  })

  const availability = useHostStructuredAgentAvailability(
    runtimeId !== undefined
      ? {
          executionHostId,
          runtimeId,
          pairingRevision,
          contact: `${hostStatus?.connectionGeneration ?? 0}:${hostStatus?.hostContactEpoch ?? 0}`,
          hold: true
        }
      : null
  )

  const [updatingId, setUpdatingId] = useState<string | null>(null)
  const [registryById, setRegistryById] = useState<ReadonlyMap<string, AcpRegistryCatalogEntry>>(
    () => new Map()
  )
  const agents = setting.state === 'ready' ? setting.value : EMPTY_CUSTOM_ACP_AGENTS
  const agentsRef = useRef(agents)
  useEffect(() => {
    agentsRef.current = agents
  }, [agents])
  const hasRegistryAgents = agents.some((item) => Boolean(item.registry))
  const atLimit = agents.length >= CUSTOM_ACP_AGENT_LIMIT

  useEffect(() => {
    if (!hasRegistryAgents) {
      return
    }
    let cancelled = false
    void readAcpRegistryCatalog(hostScope.target)
      .then((catalog) => {
        if (!cancelled) {
          setRegistryById(new Map(catalog.agents.map((item) => [item.id, item])))
        }
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [hasRegistryAgents, hostScope.target])

  const saveAndRefresh = async (next: CustomAcpAgentConfig[]): Promise<void> => {
    const saved = await update(next)
    if (!saved) {
      throw new Error(getHostSettingUpdateFailedMessage(hostLabel, t))
    }
    agentsRef.current = next
    if (!environmentId) {
      await refreshLocalHostStructuredAgents()
    } else if (runtimeId !== undefined) {
      await refreshHostStructuredAgents(
        executionHostId,
        verified?.capabilities ?? [STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY],
        runtimeId
      )
    }
  }

  const saveAgent = async (saved: CustomAcpAgentConfig): Promise<void> => {
    const current = agentsRef.current
    const exists = current.some((item) => item.id === saved.id)
    const next = exists
      ? current.map((item) => (item.id === saved.id ? saved : item))
      : [...current, saved]
    await saveAndRefresh(next)
  }

  const removeAgent = async (agent: CustomAcpAgentConfig): Promise<void> => {
    await saveAndRefresh(agentsRef.current.filter((item) => item.id !== agent.id))
    if (agent.registry) {
      void removeAcpRegistryRuntime(hostScope.target, agent.registry.id).catch(() => undefined)
    }
  }

  const updateRegistryAgent = async (agent: CustomAcpAgentConfig): Promise<void> => {
    if (!agent.registry || updatingId) {
      return
    }
    setUpdatingId(agent.id)
    await installAcpRegistryAgent(hostScope.target, {
      registryId: agent.registry.id,
      distribution: agent.registry.distribution,
      ...(agent.env ? { env: agent.env } : {})
    })
      .then(async (result) => {
        await saveAgent(result.agent)
        toast.success(
          t('settings.chat.acpRegistry.updatedToast', 'Updated {{name}} to v{{version}}.', {
            name: result.agent.name,
            version: result.agent.registry?.version ?? ''
          })
        )
      })
      .catch((error: unknown) => {
        toast.error(
          error instanceof Error
            ? error.message
            : t('settings.chat.acpRegistry.updateFailed', 'Could not update {{name}}.', {
                name: agent.name
              })
        )
      })
      .finally(() => {
        setUpdatingId(null)
      })
  }

  return {
    hostLabel,
    target: hostScope.target,
    setting,
    agents,
    availability,
    atLimit,
    updatingId,
    registryById,
    saveAgent,
    removeAgent,
    updateRegistryAgent
  }
}

export type CustomAcpAgentsController = ReturnType<typeof useCustomAcpAgentsController>
