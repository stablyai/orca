import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react'
import { Alert } from 'react-native'
import * as z from 'zod'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import type { TerminalClientFocusTarget } from '../../../../src/shared/terminal/client-focus/terminal-client-focus-protocol'
import {
  clearPendingMobileTerminalLink,
  readPendingMobileTerminalLink,
  subscribePendingMobileTerminalLink,
  type PendingMobileTerminalLink
} from '../../components/markdown/links/markdown-terminal-link-handler'
import {
  selectConnectableHostProfiles,
  sortHostsByLastConnected
} from '../../host-catalog/host-catalog-selection'
import { loadHostCatalog } from '../../host-catalog/host-store'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { connectionHostStatus } from '../../query/host-status-query'
import { openMobileAgentMessageTerminal } from '../../session/tabs/mobile-agent-message-terminal'
import { sessionTabsListRead } from '../../session/tabs/mobile-session-tab-read-operations'
import { useOpenMobileSession } from '../../session/use-open-mobile-session'
import { useRpcClientContext } from '../../transport/connection/client-context'
import { subscribeSharedClientEvents } from '../../transport/connection/shared-client-events'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  relaysToServers,
  scopeRpcClientToExecutionHost
} from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { relayHostsFeed } from '../../worktree/execution-hosts/relay-hosts-feed'
import { sessionTerminalClientFocusResult } from '../session/mobile-session-terminal-operations'
import {
  resolveMobileClientFocusTarget,
  resolveMobileTerminalEnvironmentTargets,
  type MobileTerminalDirectHostCandidate,
  type MobileTerminalHostPlace,
  type MobileTerminalRelayedHostCandidate
} from './mobile-terminal-link-target'

const TERMINAL_LINK_OPEN_TIMEOUT_MS = 10_000

const tabsSchema = z.object({
  tabs: z.array(
    z.object({
      type: z.string(),
      id: z.string().min(1),
      terminal: z.string().nullable().optional(),
      parentTabId: z.string().optional(),
      leafId: z.string().optional()
    })
  )
})

function scopedClientForPlace(pairedClient: RpcClient, place: MobileTerminalHostPlace): RpcClient {
  return place.executionHost && place.executionHost !== LOCAL_EXECUTION_HOST_ID
    ? scopeRpcClientToExecutionHost(pairedClient, place.executionHost)
    : pairedClient
}

async function collectMobileHostCandidates(
  allClients: readonly { hostId: string; client: RpcClient }[]
): Promise<{
  directHosts: MobileTerminalDirectHostCandidate[]
  relayedHosts: MobileTerminalRelayedHostCandidate[]
  clientsByHostId: Map<string, RpcClient>
}> {
  const clientsByHostId = new Map(allClients.map((entry) => [entry.hostId, entry.client]))
  const catalog = await loadHostCatalog().catch(() => [])
  const profiles = sortHostsByLastConnected(selectConnectableHostProfiles(catalog))
  const directHosts: MobileTerminalDirectHostCandidate[] = []
  const seenHostIds = new Set<string>()

  for (const profile of profiles) {
    seenHostIds.add(profile.id)
    const client = clientsByHostId.get(profile.id)
    const status = client ? connectionHostStatus(client)?.status : undefined
    directHosts.push({
      hostId: profile.id,
      name: profile.name,
      machineName: status?.machineName ?? profile.lastKnownMachineName ?? null,
      runtimeId: status?.runtimeId ?? null,
      installationId: status?.hostDescriptor?.installationId ?? null
    })
  }
  for (const entry of allClients) {
    if (seenHostIds.has(entry.hostId)) {
      continue
    }
    const status = connectionHostStatus(entry.client)?.status
    directHosts.push({
      hostId: entry.hostId,
      name: status?.machineName ?? entry.hostId,
      machineName: status?.machineName ?? null,
      runtimeId: status?.runtimeId ?? null,
      installationId: status?.hostDescriptor?.installationId ?? null
    })
  }

  const relayedHosts: MobileTerminalRelayedHostCandidate[] = []
  await Promise.all(
    allClients.map(async ({ hostId, client }) => {
      const status = connectionHostStatus(client)?.status
      const capabilities = status?.capabilities ?? []
      if (client.getState() !== 'connected' || !relaysToServers(client, capabilities)) {
        return
      }
      const feed = relayHostsFeed(client)
      const hosts = feed.getAllSnapshot() ?? (await feed.readAll().catch(() => null))
      if (!hosts) {
        return
      }
      for (const host of hosts) {
        relayedHosts.push({
          pairedHostId: hostId,
          executionHost: host.hostId,
          name: host.label,
          installationId: host.installationId ?? null
        })
      }
    })
  )

  return { directHosts, relayedHosts, clientsByHostId }
}

async function resolvePaneKeyForFocusTarget(
  client: RpcClient,
  target: TerminalClientFocusTarget
): Promise<string | undefined> {
  if (target.leafId) {
    return `${target.tabId}:${target.leafId}`
  }
  if (client.getState() !== 'connected') {
    return undefined
  }
  try {
    const response = await sessionTabsListRead.request(
      client,
      { worktree: `id:${target.worktreeId}` },
      { timeoutMs: 4000, failWhenDisconnected: true }
    )
    if (!response.ok) {
      return undefined
    }
    const parsed = tabsSchema.safeParse(response.result)
    if (!parsed.success) {
      return undefined
    }
    const match = parsed.data.tabs.find(
      (tab) =>
        tab.type === 'terminal' &&
        ((target.handle && tab.terminal === target.handle) ||
          (tab.parentTabId ?? tab.id) === target.tabId)
    )
    if (!match?.leafId) {
      return undefined
    }
    return `${match.parentTabId ?? match.id}:${match.leafId}`
  } catch {
    return undefined
  }
}

/** Handles both tapped `terminal:` markdown links and incoming `orca terminal switch --on-client` focus requests. */
export function MobileTerminalFocusRouter(): null {
  const pendingLink = useSyncExternalStore(
    subscribePendingMobileTerminalLink,
    readPendingMobileTerminalLink
  )
  const rpcClients = useRpcClientContext()
  const openMobileSession = useOpenMobileSession()
  const t = useMobileTranslation()
  const linkGenerationRef = useRef(0)

  const navigateToPlace = useCallback(
    (place: MobileTerminalHostPlace, worktreeId: string, paneKey?: string) => {
      openMobileSession({
        hostId: place.hostId,
        worktreeId,
        ...(paneKey ? { paneKey } : {}),
        ...(place.executionHost && place.executionHost !== LOCAL_EXECUTION_HOST_ID
          ? { executionHost: place.executionHost }
          : {})
      })
    },
    [openMobileSession]
  )

  const handleLink = useCallback(
    async (link: PendingMobileTerminalLink) => {
      const generation = ++linkGenerationRef.current
      const isCurrent = (): boolean => linkGenerationRef.current === generation
      try {
        const { directHosts, relayedHosts, clientsByHostId } = await collectMobileHostCandidates(
          rpcClients.getAllClients()
        )
        if (!isCurrent()) {
          return
        }
        const resolution = resolveMobileTerminalEnvironmentTargets(
          link.reference,
          link.origin,
          directHosts,
          relayedHosts
        )
        if (resolution.kind === 'ambiguous') {
          Alert.alert(
            t('bots.terminalLink.title', 'Terminal unavailable'),
            t(
              'bots.terminalLink.ambiguousEnvironment',
              'Multiple paired servers match "{{environment}}".',
              { environment: link.reference.environment ?? '' }
            )
          )
          return
        }
        if (resolution.kind === 'missing') {
          Alert.alert(
            t('bots.terminalLink.title', 'Terminal unavailable'),
            t(
              'bots.terminalLink.unknownEnvironment',
              'Server "{{environment}}" is not paired on this device.',
              { environment: link.reference.environment ?? '' }
            )
          )
          return
        }
        const deadline = Date.now() + TERMINAL_LINK_OPEN_TIMEOUT_MS
        for (const place of resolution.targets) {
          const pairedClient = clientsByHostId.get(place.hostId)
          if (!pairedClient || pairedClient.getState() !== 'connected') {
            continue
          }
          const scopedClient = scopedClientForPlace(pairedClient, place)
          const opened = await openMobileAgentMessageTerminal(
            scopedClient,
            link.reference.handle,
            isCurrent,
            deadline
          )
          if (!isCurrent()) {
            return
          }
          if (!('failure' in opened)) {
            navigateToPlace(place, opened.worktreeId, opened.paneKey)
            return
          }
        }
        if (isCurrent()) {
          Alert.alert(
            t('bots.terminalLink.title', 'Terminal unavailable'),
            t(
              'bots.terminalLink.unavailable',
              'Terminal is no longer running or its host is unreachable.'
            )
          )
        }
      } finally {
        clearPendingMobileTerminalLink(link.id)
      }
    },
    [navigateToPlace, rpcClients, t]
  )

  useEffect(() => {
    if (!pendingLink) {
      return
    }
    void handleLink(pendingLink)
  }, [handleLink, pendingLink])

  const handleClientFocusRequest = useCallback(
    async (
      originHostId: string,
      originClient: RpcClient,
      requestId: string,
      target: TerminalClientFocusTarget
    ) => {
      let navigated = false
      try {
        const { directHosts, relayedHosts, clientsByHostId } = await collectMobileHostCandidates(
          rpcClients.getAllClients()
        )
        const place = resolveMobileClientFocusTarget(
          originHostId,
          target,
          directHosts,
          relayedHosts
        )
        if (place) {
          const pairedClient = clientsByHostId.get(place.hostId)
          const scopedClient = pairedClient ? scopedClientForPlace(pairedClient, place) : null
          const paneKey = scopedClient
            ? await resolvePaneKeyForFocusTarget(scopedClient, target)
            : target.leafId
              ? `${target.tabId}:${target.leafId}`
              : undefined
          navigateToPlace(place, target.worktreeId, paneKey)
          navigated = true
        }
      } catch {
        navigated = false
      }
      try {
        await sessionTerminalClientFocusResult.request(
          originClient,
          { requestId, navigated },
          { timeoutMs: 5000, failWhenDisconnected: true }
        )
      } catch {
        // The server stops waiting on its own deadline.
      }
    },
    [navigateToPlace, rpcClients]
  )

  useEffect(() => {
    const stops = new Map<RpcClient, () => void>()
    const syncSubscriptions = (): void => {
      const active = new Map<RpcClient, string>()
      for (const entry of rpcClients.getAllClients()) {
        active.set(entry.client, entry.hostId)
      }
      for (const [client, stop] of stops) {
        if (!active.has(client)) {
          stop()
          stops.delete(client)
        }
      }
      for (const [client, hostId] of active) {
        if (stops.has(client)) {
          continue
        }
        const stop = subscribeSharedClientEvents(client, (event) => {
          if (event.type === 'terminalFocusRequested') {
            void handleClientFocusRequest(hostId, client, event.requestId, event.target)
          }
        })
        stops.set(client, stop)
      }
    }
    syncSubscriptions()
    const unsubscribeAll = rpcClients.subscribeAllHosts(syncSubscriptions)
    return () => {
      unsubscribeAll()
      for (const stop of stops.values()) {
        stop()
      }
      stops.clear()
    }
  }, [handleClientFocusRequest, rpcClients])

  return null
}
