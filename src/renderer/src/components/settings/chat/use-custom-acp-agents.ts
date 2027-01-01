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

function upsertCustomAcpAgent(
  current: readonly CustomAcpAgentConfig[],
  saved: CustomAcpAgentConfig
): CustomAcpAgentConfig[] {
  const exists = current.some((item) => item.id === saved.id)
  return exists ? current.map((item) => (item.id === saved.id ? saved : item)) : [...current, saved]
}

/** Takes the new version's launch and icon, and keeps what may have been edited while it downloaded. */
function applyRegistryUpdate(
  current: CustomAcpAgentConfig,
  updated: CustomAcpAgentConfig
): CustomAcpAgentConfig {
  const { name, env, fullAccessArgs, permissionModes, loginCommand } = current
  return {
    ...updated,
    name,
    env: { ...updated.env, ...env },
    fullAccessArgs,
    permissionModes,
    loginCommand
  }
}

/** Keeps what an update brought in after the form was opened; the form still holds the old version. */
function applyFormEdit(
  current: CustomAcpAgentConfig | undefined,
  opened: CustomAcpAgentConfig | null | undefined,
  saved: CustomAcpAgentConfig
): CustomAcpAgentConfig {
  if (!opened || !saved.registry || current?.registry?.id !== saved.registry.id) {
    return saved
  }
  const addedEnv = Object.entries(current.env ?? {}).filter(
    ([key]) => !Object.hasOwn(opened.env ?? {}, key)
  )
  const { iconUrl, iconMonochrome } = saved.iconUrl === opened.iconUrl ? current : saved
  return {
    ...saved,
    command: current.command,
    args: current.args,
    registry: current.registry,
    env: { ...Object.fromEntries(addedEnv), ...saved.env },
    iconUrl,
    iconMonochrome
  }
}

type AcpMutationTarget = {
  ownerKey: string
  /** Null until this host's list was read: saving replaces the whole list. */
  loadedAgents: CustomAcpAgentConfig[] | null
  update: (value: CustomAcpAgentConfig[]) => Promise<boolean>
  hostLabel: string
  environmentId: string | null
  executionHostId: string
  runtimeId: string | null | undefined
  capabilities: readonly string[] | undefined
}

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
  const ownerKey = environmentId ? `env:${environmentId}@${pairingRevision ?? ''}` : 'local'
  const agents = setting.state === 'ready' ? setting.value : EMPTY_CUSTOM_ACP_AGENTS
  const agentsByOwnerRef = useRef(new Map<string, CustomAcpAgentConfig[]>())
  const writeChainByOwnerRef = useRef(new Map<string, Promise<void>>())
  useEffect(() => {
    if (setting.state === 'ready') {
      agentsByOwnerRef.current.set(ownerKey, setting.value)
    }
  }, [ownerKey, setting])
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

  const currentMutationTarget = (): AcpMutationTarget => ({
    ownerKey,
    loadedAgents: setting.state === 'ready' ? setting.value : null,
    update,
    hostLabel,
    environmentId,
    executionHostId,
    runtimeId,
    capabilities: verified?.capabilities
  })

  const enqueueOwnerMutation = (
    dest: AcpMutationTarget,
    mutate: (current: CustomAcpAgentConfig[]) => CustomAcpAgentConfig[]
  ): Promise<void> => {
    const previous = writeChainByOwnerRef.current.get(dest.ownerKey) ?? Promise.resolve()
    const run = previous.then(async () => {
      const current =
        dest.loadedAgents && (agentsByOwnerRef.current.get(dest.ownerKey) ?? dest.loadedAgents)
      const next = current && mutate(current)
      if (!next || !(await dest.update(next))) {
        throw new Error(getHostSettingUpdateFailedMessage(dest.hostLabel, t))
      }
      agentsByOwnerRef.current.set(dest.ownerKey, next)
      if (!dest.environmentId) {
        await refreshLocalHostStructuredAgents()
      } else if (dest.runtimeId !== undefined) {
        await refreshHostStructuredAgents(
          dest.executionHostId,
          dest.capabilities ?? [STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY],
          dest.runtimeId
        )
      }
    })
    writeChainByOwnerRef.current.set(
      dest.ownerKey,
      run.catch(() => undefined)
    )
    return run
  }

  /** `opened` is the agent as its edit form was opened. */
  const saveAgent = async (
    saved: CustomAcpAgentConfig,
    opened?: CustomAcpAgentConfig | null
  ): Promise<void> => {
    await enqueueOwnerMutation(currentMutationTarget(), (current) => {
      const item = current.find(({ id }) => id === saved.id)
      return upsertCustomAcpAgent(current, applyFormEdit(item, opened, saved))
    })
  }

  const removeAgent = async (agent: CustomAcpAgentConfig): Promise<void> => {
    const capturedTarget = hostScope.target
    await enqueueOwnerMutation(currentMutationTarget(), (current) =>
      current.filter((item) => item.id !== agent.id)
    )
    if (agent.registry) {
      void removeAcpRegistryRuntime(capturedTarget, agent.registry.id).catch(() => undefined)
    }
  }

  const updateRegistryAgent = async (agent: CustomAcpAgentConfig): Promise<void> => {
    const { registry } = agent
    if (!registry || updatingId) {
      return
    }
    const capturedTarget = hostScope.target
    const capturedDest = currentMutationTarget()
    setUpdatingId(agent.id)
    await installAcpRegistryAgent(capturedTarget, {
      registryId: registry.id,
      distribution: registry.distribution,
      ...(agent.env ? { env: agent.env } : {})
    })
      .then(async (result) => {
        let updated = false
        await enqueueOwnerMutation(capturedDest, (current) => {
          const item = current.find(({ id }) => id === result.agent.id)
          if (!item) {
            // Removed while it downloaded: drop the files too, as Remove does.
            void removeAcpRegistryRuntime(capturedTarget, registry.id).catch(() => undefined)
          }
          if (!item?.registry) {
            return current
          }
          updated = true
          return upsertCustomAcpAgent(current, applyRegistryUpdate(item, result.agent))
        })
        if (!updated) {
          return
        }
        toast.success(
          t('settings.chat.acpRegistry.updatedToast', 'Updated {{name}} to v{{version}}.', {
            name: result.agent.name,
            version: result.agent.registry?.version ?? ''
          })
        )
      })
      .catch((error: unknown) => {
        // Removing it deletes the download's folder, so that failure is expected.
        const known = agentsByOwnerRef.current.get(capturedDest.ownerKey)
        if (known && !known.some(({ id }) => id === agent.id)) {
          return
        }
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
