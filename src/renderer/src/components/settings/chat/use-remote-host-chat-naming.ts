import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RpcSendParamsExcept } from '#shared/rpc-contract/rpc-send-params'
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import { toast } from 'sonner'
import type { SourceControlAiSettingsPatch } from '../../../../../shared/source-control/ai/settings/source-control-ai-settings-types'
import { getDefaultSourceControlAiSettings } from '../../../../../shared/source-control/ai/settings/source-control-ai-settings'
import {
  HostChatNamingUpdateSchema,
  hostChatNamingUpdateFromSourceControlAiPatch,
  readHostChatNamingSettings,
  sourceControlAiSettingsFromHostChatNaming,
  type HostChatNamingSettings
} from '../../../../../shared/settings/host-chat-naming-settings'
import { isTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-config'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import { errorMessage } from '../../../../../shared/errors/error-message'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  getRuntimeEnvironmentRevision,
  onRuntimeEnvironmentRevisionsPublished
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { HOST_SETTINGS_TIMEOUT_MS } from '../host-scope/host-settings-read'
import { useServerSettingValue } from '../host-scope/use-host-setting'

export type RemoteChatNamingSnapshot = {
  chatNaming: HostChatNamingSettings
  defaultTuiAgent: TuiAgent | 'blank' | null
  disabledTuiAgents: TuiAgent[]
}

function readRemoteChatNamingSnapshot(
  reply: Readonly<Record<string, unknown>>
): RemoteChatNamingSnapshot | undefined {
  const chatNaming = readHostChatNamingSettings(reply)
  if (!chatNaming) {
    return undefined
  }
  const rawDefault = reply.defaultTuiAgent
  const defaultTuiAgent: TuiAgent | 'blank' | null =
    rawDefault === 'blank' || (typeof rawDefault === 'string' && isTuiAgent(rawDefault))
      ? rawDefault
      : null
  const disabledTuiAgents = Array.isArray(reply.disabledTuiAgents)
    ? reply.disabledTuiAgents.filter((v): v is TuiAgent => typeof v === 'string' && isTuiAgent(v))
    : []
  return { chatNaming, defaultTuiAgent, disabledTuiAgents }
}

type OwnerQueueState = {
  tail: Promise<void>
  inFlight: number
  confirmed: HostChatNamingSettings
}

type DiscoveryOverlay = Pick<
  HostChatNamingSettings,
  'discoveredModelsByAgent' | 'discoveredModelsByAgentByHost' | 'discoveredAtByAgentByHost'
>

const EMPTY_DISCOVERY_BASE: HostChatNamingSettings = {
  recipe: { commandInputTemplate: '{basePrompt}' },
  customAgentCommand: ''
}

function extractDiscovery(settings: HostChatNamingSettings): DiscoveryOverlay {
  const { discoveredModelsByAgent, discoveredModelsByAgentByHost, discoveredAtByAgentByHost } =
    settings
  return {
    ...(discoveredModelsByAgent ? { discoveredModelsByAgent } : {}),
    ...(discoveredModelsByAgentByHost ? { discoveredModelsByAgentByHost } : {}),
    ...(discoveredAtByAgentByHost ? { discoveredAtByAgentByHost } : {})
  }
}

type OwnerOverride<T> = { forLoaded: HostChatNamingSettings; value: T }

/** Reads and writes a paired remote host's chat naming recipe with owner-bound serialized queues and isolated model-discovery updates (#72122). */
export function useRemoteHostChatNaming(args: {
  environmentId: string | null
  isRemoteHost: boolean
  available: boolean
  updateFailedMessage: string
  writeLocalSourceControlAiSettings: (patch: SourceControlAiSettingsPatch) => Promise<void>
}) {
  const {
    environmentId,
    isRemoteHost,
    available,
    updateFailedMessage,
    writeLocalSourceControlAiSettings
  } = args
  const pairingRevision = useSyncExternalStore(
    onRuntimeEnvironmentRevisionsPublished,
    () => (environmentId ? getRuntimeEnvironmentRevision(environmentId) : undefined),
    () => (environmentId ? getRuntimeEnvironmentRevision(environmentId) : undefined)
  )
  const ownerKey =
    isRemoteHost && environmentId ? `${environmentId}@${pairingRevision ?? ''}` : null
  const remoteChatNaming = useServerSettingValue({
    environmentId: isRemoteHost && available ? environmentId : null,
    read: readRemoteChatNamingSnapshot,
    updateFailedMessage
  })
  const loadedSnapshot =
    isRemoteHost && remoteChatNaming.setting.state === 'ready'
      ? remoteChatNaming.setting.value
      : null

  const [confirmedByOwner, setConfirmedByOwner] = useState<
    Record<string, OwnerOverride<HostChatNamingSettings>>
  >({})
  const [discoveryByOwner, setDiscoveryByOwner] = useState<
    Record<string, OwnerOverride<DiscoveryOverlay>>
  >({})

  const ownerQueuesRef = useRef(new Map<string, OwnerQueueState>())
  const loadedByOwnerRef = useRef(new Map<string, HostChatNamingSettings>())
  const mountedRef = useRef(true)

  const confirmedOverride =
    ownerKey &&
    loadedSnapshot &&
    confirmedByOwner[ownerKey]?.forLoaded === loadedSnapshot.chatNaming
      ? confirmedByOwner[ownerKey].value
      : null
  const discoveryOverride =
    ownerKey &&
    loadedSnapshot &&
    discoveryByOwner[ownerKey]?.forLoaded === loadedSnapshot.chatNaming
      ? discoveryByOwner[ownerKey].value
      : null

  useLayoutEffect(() => {
    mountedRef.current = true
    if (ownerKey && loadedSnapshot) {
      loadedByOwnerRef.current.set(ownerKey, loadedSnapshot.chatNaming)
      const base = confirmedOverride ?? loadedSnapshot.chatNaming
      const existing = ownerQueuesRef.current.get(ownerKey)
      if (!existing) {
        ownerQueuesRef.current.set(ownerKey, {
          tail: Promise.resolve(),
          inFlight: 0,
          confirmed: base
        })
      } else if (existing.inFlight === 0) {
        existing.confirmed = base
      }
    }
    return () => {
      mountedRef.current = false
    }
  }, [ownerKey, loadedSnapshot, confirmedOverride])

  const effectiveChatNaming = useMemo(() => {
    if (!ownerKey || !loadedSnapshot) {
      return null
    }
    const base = confirmedOverride ?? loadedSnapshot.chatNaming
    return discoveryOverride ? { ...base, ...discoveryOverride } : base
  }, [ownerKey, loadedSnapshot, confirmedOverride, discoveryOverride])

  const remoteSnapshot = useMemo<RemoteChatNamingSnapshot | null>(() => {
    if (!loadedSnapshot || !effectiveChatNaming) {
      return null
    }
    return { ...loadedSnapshot, chatNaming: effectiveChatNaming }
  }, [loadedSnapshot, effectiveChatNaming])

  const remoteSourceControlAi = useMemo(() => {
    if (!isRemoteHost) {
      return undefined
    }
    return effectiveChatNaming
      ? sourceControlAiSettingsFromHostChatNaming(effectiveChatNaming)
      : getDefaultSourceControlAiSettings()
  }, [isRemoteHost, effectiveChatNaming])

  // Bind every queued recipe save to the exact environmentId + pairingRevision captured at invocation time.
  const writeRecipeSettings = useCallback(
    async (patch: SourceControlAiSettingsPatch): Promise<void> => {
      if (!isRemoteHost) {
        await writeLocalSourceControlAiSettings(patch)
        return
      }
      if (!environmentId || !ownerKey) {
        throw new Error('host_chat_naming_unavailable')
      }
      const targetEnvId = environmentId
      const targetRevision = pairingRevision
      const targetOwnerKey = ownerKey
      const loadedAtCall = loadedSnapshot?.chatNaming
      const entry = ownerQueuesRef.current.get(targetOwnerKey)
      if (!entry || !loadedAtCall) {
        throw new Error('host_chat_naming_unavailable')
      }
      entry.inFlight += 1
      const run = entry.tail.then(async () => {
        const update = hostChatNamingUpdateFromSourceControlAiPatch(entry.confirmed, patch)
        if (Object.keys(update).length === 0) {
          return
        }
        const validated = HostChatNamingUpdateSchema.safeParse(update)
        if (!validated.success) {
          const message = validated.error.issues[0]?.message ?? 'Invalid chat naming settings.'
          toast.error(updateFailedMessage, {
            id: `host-setting:${targetEnvId}`,
            description: message
          })
          throw new Error(message)
        }
        try {
          const result = await callRuntimeRpc(
            { kind: 'environment', environmentId: targetEnvId },
            'settings.update',
            { chatNaming: validated.data },
            {
              timeoutMs: HOST_SETTINGS_TIMEOUT_MS,
              expectedEnvironmentPairingRevision: targetRevision
            }
          )
          const confirmed = readHostChatNamingSettings(result.settings)
          if (confirmed) {
            entry.confirmed = confirmed
            if (mountedRef.current) {
              // Anchor to the latest snapshot seen for this owner so a reconnect refetch during the RPC doesn't hide the persisted save.
              const anchor = loadedByOwnerRef.current.get(targetOwnerKey) ?? loadedAtCall
              setConfirmedByOwner((prev) => ({
                ...prev,
                [targetOwnerKey]: { forLoaded: anchor, value: confirmed }
              }))
            }
          }
        } catch (error) {
          toast.error(updateFailedMessage, {
            id: `host-setting:${targetEnvId}`,
            description: errorMessage(error)
          })
          throw error
        }
      })
      entry.tail = run
        .catch(() => {})
        .finally(() => {
          entry.inFlight = Math.max(0, entry.inFlight - 1)
        })
      await run
    },
    [
      isRemoteHost,
      environmentId,
      ownerKey,
      pairingRevision,
      loadedSnapshot,
      updateFailedMessage,
      writeLocalSourceControlAiSettings
    ]
  )

  // Discovery writes target their originating host only, send only the discovered agent's data, and refresh picker catalogs directly.
  const writeDiscoveredModels = useCallback(
    async (patch: SourceControlAiSettingsPatch): Promise<void> => {
      if (!isRemoteHost) {
        await writeLocalSourceControlAiSettings(patch)
        return
      }
      if (!environmentId || !ownerKey || !loadedSnapshot) {
        return
      }
      const targetEnvId = environmentId
      const targetRevision = pairingRevision
      const targetOwnerKey = ownerKey
      const loadedAtCall = loadedSnapshot.chatNaming
      // Compute patch against an empty catalog so only the newly discovered agent is sent.
      const update = hostChatNamingUpdateFromSourceControlAiPatch(EMPTY_DISCOVERY_BASE, patch)
      const discoveryUpdate = extractDiscovery({ ...EMPTY_DISCOVERY_BASE, ...update })
      if (Object.keys(discoveryUpdate).length === 0) {
        return
      }
      try {
        const result = await callRuntimeRpc<RpcResultByMethod['settings.update']>(
          { kind: 'environment', environmentId: targetEnvId },
          'settings.update',
          { chatNaming: discoveryUpdate } satisfies RpcSendParamsExcept<
            'settings.update',
            'chatNaming'
          >,
          {
            timeoutMs: HOST_SETTINGS_TIMEOUT_MS,
            expectedEnvironmentPairingRevision: targetRevision
          }
        )
        const confirmed = readHostChatNamingSettings(result.settings)
        if (confirmed && mountedRef.current) {
          const anchor = loadedByOwnerRef.current.get(targetOwnerKey) ?? loadedAtCall
          setDiscoveryByOwner((prev) => ({
            ...prev,
            [targetOwnerKey]: { forLoaded: anchor, value: extractDiscovery(confirmed) }
          }))
        }
      } catch {
        // Best-effort discovery persistence; never disturb recipe dirty/rollback state.
      }
    },
    [
      isRemoteHost,
      environmentId,
      ownerKey,
      pairingRevision,
      loadedSnapshot,
      writeLocalSourceControlAiSettings
    ]
  )

  return {
    pairingRevision,
    state: remoteChatNaming.setting.state,
    remoteSnapshot,
    remoteSourceControlAi,
    writeRecipeSettings,
    writeDiscoveredModels
  }
}
