import { optionalSettingsRead } from '../../../settings/mobile-settings-read-operations'
import { useCallback, useEffect, useRef, useState } from 'react'
import { hasUsableLinearAccess } from '#shared/linear/linear-usable-access'
import type { PersistedTrustedOrcaHooks } from '#shared/workspace-setup/orca-yaml-hook-types'
import type { RpcAcceptedResult } from '../../../transport/rpc/rpc-accepted-result'
import { readAcrossReconnect } from '../../../transport/rpc/read-across-reconnect'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../../transport/rpc/rpc-wire-types'
import {
  taskLinearStatusRead,
  taskPreflightRead
} from '../../../tasks/screen-state/mobile-task-runtime-operations'
import { mobileTaskProviders } from '../../../tasks/mobile-task-providers'
import { resolveLinearStatusWorkspaceId } from '../../../tasks/screen-state/task-queries'
import {
  filterAvailableTaskProviders,
  normalizeVisibleTaskProviders,
  type TaskProvider
} from '#shared/work-items/task-providers'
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

function settledValue<Value>(
  entry: PromiseSettledResult<RpcResponse>,
  interpret: (reply: RpcResponse) => RpcAcceptedResult<Value>
): Value | undefined {
  if (entry.status !== 'fulfilled') {
    return undefined
  }
  const verdict = interpret(entry.value)
  return verdict.accepted ? verdict.value : undefined
}

type OwnedRuntimeContext = {
  owner: { hostId: string | undefined; serverId: string | undefined }
  runtimeSettings: NewWorktreeRuntimeSettings | null
  settingsPending: boolean
  defaultWorktreeHostId: NewWorktreeRuntimeSettings['defaultWorktreeHostId']
  defaultWorktreeHostAccepted: boolean
  trustedOrcaHooks: PersistedTrustedOrcaHooks
  availableProviders: TaskProvider[]
  linearWorkspaceId: string | null
}

// Shown at once on the next opening, until that one's own read lands.
const lastSettings = new Map<string, NewWorktreeRuntimeSettings>()
const settingsKey = (hostId: string | undefined, serverId: string | undefined) =>
  `${hostId ?? ''}\n${serverId ?? ''}`

export function useNewWorkspaceRuntimeContext(
  client: RpcClient | null,
  visible: boolean,
  hostId?: string,
  serverId?: string,
  setDesktopStartsInLastWorkspace?: (last: boolean) => void
): {
  runtimeSettings: NewWorktreeRuntimeSettings | null
  settingsPending: boolean
  defaultWorktreeHostId: NewWorktreeRuntimeSettings['defaultWorktreeHostId']
  defaultWorktreeHostAccepted: boolean
  setRuntimeSettings: (settings: NewWorktreeRuntimeSettings) => void
  trustedOrcaHooks: PersistedTrustedOrcaHooks
  setTrustedOrcaHooks: (trust: PersistedTrustedOrcaHooks) => void
  availableProviders: TaskProvider[]
  linearWorkspaceId: string | null
  jiraConnection: MobileJiraConnection
} {
  // The paired desktop owns this preference even when its default project is on a server.
  const desktopRead = useRef(0)
  // Owned by the selected host, not the client object, which is rebuilt when any server's relay
  // changes. A fresh owner per selection keeps A -> B -> A from reviving the first A's callbacks.
  const [context, setContext] = useState<OwnedRuntimeContext>(() => ({
    owner: { hostId, serverId },
    runtimeSettings: lastSettings.get(settingsKey(hostId, serverId)) ?? null,
    settingsPending: true,
    defaultWorktreeHostId: null,
    defaultWorktreeHostAccepted: false,
    trustedOrcaHooks: {},
    availableProviders: [],
    linearWorkspaceId: null
  }))
  const { owner } = context
  const matchesOwner = owner.hostId === hostId && owner.serverId === serverId
  if (!matchesOwner) {
    setContext({
      owner: { hostId, serverId },
      runtimeSettings: lastSettings.get(settingsKey(hostId, serverId)) ?? null,
      settingsPending: true,
      defaultWorktreeHostId: null,
      defaultWorktreeHostAccepted: false,
      trustedOrcaHooks: {},
      availableProviders: [],
      linearWorkspaceId: null
    })
  }
  const runtimeSettings = matchesOwner ? context.runtimeSettings : null
  const defaultWorktreeHostId = matchesOwner ? context.defaultWorktreeHostId : null
  const defaultWorktreeHostAccepted = matchesOwner ? context.defaultWorktreeHostAccepted : false
  const trustedOrcaHooks = matchesOwner ? context.trustedOrcaHooks : {}
  const availableProviders = matchesOwner ? context.availableProviders : []
  const linearWorkspaceId = matchesOwner ? context.linearWorkspaceId : null
  const publish = useCallback(
    (patch: Partial<Omit<OwnedRuntimeContext, 'owner'>>) => {
      setContext((current) => (current.owner === owner ? { ...current, ...patch } : current))
    },
    [owner]
  )
  const setRuntimeSettings = useCallback(
    (settings: NewWorktreeRuntimeSettings) => {
      lastSettings.set(settingsKey(owner.hostId, owner.serverId), settings)
      publish({ runtimeSettings: settings, settingsPending: false })
    },
    [owner, publish]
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
    const reading = new AbortController()
    const { signal } = reading
    const read = (request: (host: RpcClient) => Promise<RpcResponse>) =>
      readAcrossReconnect(client, () => request(client), signal)
    void (async () => {
      const probes = Promise.allSettled([
        read(taskPreflightRead.request),
        read(taskLinearStatusRead.request)
      ])
      const jiraProbe = Promise.allSettled([read(jiraConnectionStatusProbe.request)])
      const desktopRequest = serverId ? null : ++desktopRead.current
      const defaultHostReadToken =
        !serverId && hostId ? beginDefaultWorktreeHostRead(hostId) : undefined
      // Publish an accepted defaultWorktreeHostId as soon as settings settles while keeping runtimeSettings batched with UI state.
      const settingsPromise = read(optionalSettingsRead.request)
        .then((reply) => {
          const settingsResult = optionalSettingsRead.interpret(reply)
          const value = settingsResult.accepted
            ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Preserve the established response shape at this boundary.
              (settingsResult.value as NewWorktreeRuntimeSettings & {
                visibleTaskProviders?: unknown
              })
            : null
          if (desktopRequest === desktopRead.current && settingsResult.accepted) {
            setDesktopStartsInLastWorkspace?.(value?.newChatsStartIn === 'last')
          }
          // Refresh the per-host cache from an accepted desktop reply even if repoServer switched mid-open.
          if (!serverId && hostId && settingsResult.accepted) {
            writeCachedDefaultWorktreeHost(
              hostId,
              value?.defaultWorktreeHostId ?? null,
              defaultHostReadToken
            )
          }
          if (!signal.aborted && !serverId && !hostId && settingsResult.accepted) {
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
        read(newWorkspaceUiStateRead.request).then(
          (value) => ({ status: 'fulfilled' as const, value }),
          (reason) => ({ status: 'rejected' as const, reason })
        )
      ])
      if (signal.aborted) {
        return
      }
      if (settingsValue) {
        setRuntimeSettings(settingsValue)
      } else {
        publish({ settingsPending: false })
      }
      if (uiRes.status === 'fulfilled') {
        const ui = newWorkspaceUiStateRead.interpret(uiRes.value)
        if (ui.accepted) {
          setTrustedOrcaHooks(ui.value?.trustedOrcaHooks ?? {})
        }
      }

      const [preflightRes, linearRes] = await probes
      if (signal.aborted) {
        return
      }
      const glabInstalled =
        readProbeMember(
          readProbeMember(settledValue(preflightRes, taskPreflightRead.interpret), 'glab'),
          'installed'
        ) === true
      const linearStatus = settledValue(linearRes, taskLinearStatusRead.interpret)
      const linearConnected = linearStatus != null && hasUsableLinearAccess(linearStatus)
      const linearWorkspaceId = linearConnected
        ? resolveLinearStatusWorkspaceId(linearStatus)
        : null
      const visibleProviders = normalizeVisibleTaskProviders(settingsValue?.visibleTaskProviders)
      const availableProviders = mobileTaskProviders(
        filterAvailableTaskProviders(visibleProviders, {
          gitlabInstalled: glabInstalled,
          linearConnected
        }).filter((provider) => visibleProviders.includes(provider)),
        { giteaListed: false }
      )
      publish({ availableProviders, linearWorkspaceId })
      const [jiraRes] = await jiraProbe
      if (!signal.aborted) {
        setJiraConnection(
          readJiraConnectionProbeReply(jiraRes.status === 'fulfilled' ? jiraRes.value : null)
        )
      }
    })()
    return () => reading.abort()
  }, [
    visible,
    client,
    hostId,
    serverId,
    publish,
    setRuntimeSettings,
    setTrustedOrcaHooks,
    setDesktopStartsInLastWorkspace
  ])

  return {
    runtimeSettings,
    settingsPending: !matchesOwner || context.settingsPending,
    defaultWorktreeHostId,
    defaultWorktreeHostAccepted,
    setRuntimeSettings,
    trustedOrcaHooks,
    setTrustedOrcaHooks,
    availableProviders,
    linearWorkspaceId,
    jiraConnection
  }
}
