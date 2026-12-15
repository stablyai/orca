import { optionalSettingsRead } from '../../../settings/mobile-settings-read-operations'
import { subscribeSharedClientEvents } from '../../../transport/connection/shared-client-events'
import { invalidateHostSettingsCache } from '../../../query/host-settings-query'
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { PersistedTrustedOrcaHooks } from '../../../../../src/shared/workspace-setup/orca-yaml-hook-types'
import type { RpcAcceptedResult } from '../../../transport/rpc/rpc-accepted-result'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../../transport/rpc/rpc-wire-types'
import {
  taskLinearStatusRead,
  taskPreflightRead
} from '../../../tasks/screen-state/mobile-task-runtime-operations'
import {
  filterAvailableTaskProviders,
  isTaskIntegrationVisible,
  type TaskProviderAvailability,
  normalizeVisibleTaskProviders,
  type TaskProvider
} from '../../../../../src/shared/work-items/task-providers'
import {
  readJiraConnectionProbeReply,
  type MobileJiraConnection
} from '../../../tasks/providers/jira/jira-mobile-connection'
import { jiraConnectionStatusProbe } from '../../../tasks/providers/jira/mobile-jira-operations'
import { useMobileJiraConnectionState } from '../../../tasks/providers/jira/use-mobile-jira-connection-state'
import type { NewWorktreeRuntimeSettings } from './new-worktree-agent-selection'
import { newWorkspaceUiStateRead } from './new-workspace-operations'
import {
  beginDefaultWorktreeHostRead,
  writeCachedDefaultWorktreeHost
} from './use-desktop-default-worktree-host'

function readProbeMember(payload: unknown, key: string): unknown {
  return payload == null ? undefined : Object(payload)[key]
}

function settledValue(
  entry: PromiseSettledResult<RpcResponse>,
  interpret: (reply: RpcResponse) => RpcAcceptedResult<unknown>
): unknown {
  if (entry.status !== 'fulfilled') {
    return undefined
  }
  const verdict = interpret(entry.value)
  return verdict.accepted ? verdict.value : undefined
}

const providerKeys = new Set([
  'visibleTaskProviders',
  'jiraIntegrationVisible',
  'linearIntegrationVisible'
])

function visibleChoices(settings: unknown): TaskProvider[] {
  const visibility = {
    jiraIntegrationVisible: readProbeMember(settings, 'jiraIntegrationVisible') !== false,
    linearIntegrationVisible: readProbeMember(settings, 'linearIntegrationVisible') !== false
  }
  return normalizeVisibleTaskProviders(readProbeMember(settings, 'visibleTaskProviders')).filter(
    (provider) => isTaskIntegrationVisible(visibility, provider)
  )
}

type OwnedRuntimeContext = {
  owner: { hostId: string | undefined; serverId: string | undefined }
  runtimeSettings: NewWorktreeRuntimeSettings | null
  defaultWorktreeHostId: NewWorktreeRuntimeSettings['defaultWorktreeHostId']
  defaultWorktreeHostAccepted: boolean
  trustedOrcaHooks: PersistedTrustedOrcaHooks
  availability: TaskProviderAvailability | null
  providerChoices: TaskProvider[]
}

export function useNewWorkspaceRuntimeContext(
  client: RpcClient | null,
  visible: boolean,
  hostId?: string,
  serverId?: string
): {
  runtimeSettings: NewWorktreeRuntimeSettings | null
  defaultWorktreeHostId: NewWorktreeRuntimeSettings['defaultWorktreeHostId']
  defaultWorktreeHostAccepted: boolean
  setRuntimeSettings: (settings: NewWorktreeRuntimeSettings) => void
  trustedOrcaHooks: PersistedTrustedOrcaHooks
  setTrustedOrcaHooks: (trust: PersistedTrustedOrcaHooks) => void
  availableProviders: TaskProvider[]
  jiraConnection: MobileJiraConnection
} {
  // Owned by the selected host, not the client object, which is rebuilt when any server's relay
  // changes. A fresh owner per selection keeps A -> B -> A from reviving the first A's callbacks.
  const [context, setContext] = useState<OwnedRuntimeContext>(() => ({
    owner: { hostId, serverId },
    runtimeSettings: null,
    defaultWorktreeHostId: null,
    defaultWorktreeHostAccepted: false,
    trustedOrcaHooks: {},
    availability: null,
    providerChoices: []
  }))
  const { owner } = context
  const matchesOwner = owner.hostId === hostId && owner.serverId === serverId
  if (!matchesOwner) {
    setContext({
      owner: { hostId, serverId },
      runtimeSettings: null,
      defaultWorktreeHostId: null,
      defaultWorktreeHostAccepted: false,
      trustedOrcaHooks: {},
      availability: null,
      providerChoices: []
    })
  }
  const runtimeSettings = matchesOwner ? context.runtimeSettings : null
  const defaultWorktreeHostId = matchesOwner ? context.defaultWorktreeHostId : null
  const defaultWorktreeHostAccepted = matchesOwner ? context.defaultWorktreeHostAccepted : false
  const trustedOrcaHooks = matchesOwner ? context.trustedOrcaHooks : {}
  const availableProviders = useMemo(() => {
    const { availability, providerChoices } = context
    if (!matchesOwner || !availability) {
      return []
    }
    return filterAvailableTaskProviders(providerChoices, availability).filter((provider) =>
      providerChoices.includes(provider)
    )
  }, [matchesOwner, context])
  const publish = useCallback(
    (patch: Partial<Omit<OwnedRuntimeContext, 'owner'>>) => {
      setContext((current) => (current.owner === owner ? { ...current, ...patch } : current))
    },
    [owner]
  )
  const setRuntimeSettings = useCallback(
    (settings: NewWorktreeRuntimeSettings) => publish({ runtimeSettings: settings }),
    [publish]
  )
  const setTrustedOrcaHooks = useCallback(
    (trust: PersistedTrustedOrcaHooks) => publish({ trustedOrcaHooks: trust }),
    [publish]
  )
  // Tasks can offer Jira setup; the composer requires a connected site.
  const [jiraConnection, setJiraConnection] = useMobileJiraConnectionState(
    client,
    visible ? `visible:${hostId ?? ''}` : 'hidden'
  )

  useEffect(() => {
    if (!visible || !client) {
      return
    }
    let stale = false
    let revision = 0
    let refreshed = false
    // Only update source choices. Replaying the rest of the startup reads could overwrite the draft.
    const unsubscribe = subscribeSharedClientEvents(client, (event) => {
      // A real ready catches changes missed while reconnecting or before the stream first opened.
      const streamOpened = event.type === 'ready' && !('joined' in event)
      const providersChanged =
        event.type === 'settingsChanged' &&
        (!Array.isArray(event.keys) || event.keys.some((key) => providerKeys.has(key)))
      if (!streamOpened && !providersChanged) {
        return
      }
      const request = ++revision
      invalidateHostSettingsCache(client)
      void optionalSettingsRead
        .request(client)
        .then((reply) => {
          const result = optionalSettingsRead.interpret(reply)
          if (!stale && request === revision && result.accepted) {
            refreshed = true
            publish({ providerChoices: visibleChoices(result.value) })
          }
        })
        .catch(() => {
          // Keep the last accepted choices if the host disconnected during the refresh.
        })
    })
    void (async () => {
      const probes = Promise.allSettled([
        taskPreflightRead.request(client),
        taskLinearStatusRead.request(client)
      ])
      const jiraProbe = Promise.allSettled([jiraConnectionStatusProbe.request(client)])
      const defaultHostReadToken =
        !serverId && hostId ? beginDefaultWorktreeHostRead(hostId) : undefined
      // Publish an accepted defaultWorktreeHostId as soon as settings settles while keeping runtimeSettings batched with UI state.
      const settingsPromise = optionalSettingsRead
        .request(client)
        .then((reply) => {
          const settingsResult = optionalSettingsRead.interpret(reply)
          const value = settingsResult.accepted
            ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Preserve the established response shape at this boundary.
              (settingsResult.value as NewWorktreeRuntimeSettings)
            : null
          // Refresh the per-host cache from an accepted desktop reply even if repoServer switched mid-open.
          if (!serverId && hostId && settingsResult.accepted) {
            writeCachedDefaultWorktreeHost(
              hostId,
              value?.defaultWorktreeHostId ?? null,
              defaultHostReadToken
            )
          }
          if (!stale && !serverId && !hostId && settingsResult.accepted) {
            publish({
              defaultWorktreeHostId: value?.defaultWorktreeHostId ?? null,
              defaultWorktreeHostAccepted: true
            })
          }
          return value
        })
        .catch(() => null)
      const [settingsValue, uiRes] = await Promise.all([
        settingsPromise,
        newWorkspaceUiStateRead.request(client).then(
          (value) => ({ status: 'fulfilled' as const, value }),
          (reason) => ({ status: 'rejected' as const, reason })
        )
      ])
      if (stale) {
        return
      }
      if (settingsValue) {
        setRuntimeSettings(settingsValue)
      }
      if (uiRes.status === 'fulfilled') {
        const ui = newWorkspaceUiStateRead.interpret(uiRes.value)
        if (ui.accepted) {
          setTrustedOrcaHooks(ui.value?.trustedOrcaHooks ?? {})
        }
      }

      const [preflightRes, linearRes] = await probes
      if (stale) {
        return
      }
      const glabInstalled =
        readProbeMember(
          readProbeMember(settledValue(preflightRes, taskPreflightRead.interpret), 'glab'),
          'installed'
        ) === true
      const linearConnected =
        readProbeMember(settledValue(linearRes, taskLinearStatusRead.interpret), 'connected') ===
        true
      publish({
        availability: { gitlabInstalled: glabInstalled, linearConnected },
        ...(!refreshed ? { providerChoices: visibleChoices(settingsValue) } : {})
      })
      const [jiraRes] = await jiraProbe
      if (!stale) {
        setJiraConnection(
          readJiraConnectionProbeReply(jiraRes.status === 'fulfilled' ? jiraRes.value : null)
        )
      }
    })()
    return () => {
      stale = true
      unsubscribe()
    }
  }, [visible, client, hostId, serverId, publish, setRuntimeSettings, setTrustedOrcaHooks])

  return {
    runtimeSettings,
    defaultWorktreeHostId,
    defaultWorktreeHostAccepted,
    setRuntimeSettings,
    trustedOrcaHooks,
    setTrustedOrcaHooks,
    availableProviders,
    jiraConnection
  }
}
