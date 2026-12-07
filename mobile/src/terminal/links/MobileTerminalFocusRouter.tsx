import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react'
import { Alert } from 'react-native'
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
import { readRecordedHostInstallation } from '../../host-descriptors/direct-pairing-installations'
import { recordHostDescriptorFromStatus } from '../../host-descriptors/host-descriptor-recorder'
import { readHostDescriptor } from '../../host-descriptors/host-descriptor-store'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { HostStackNavigationOptions } from '../../navigation/host-stack-navigation'
import { connectionHostStatus, directConnectionEpoch } from '../../query/host-status-query'
import { useOpenMobileSession } from '../../session/use-open-mobile-session'
import { useRpcClientContext } from '../../transport/connection/client-context'
import { subscribeSharedClientEvents } from '../../transport/connection/shared-client-events'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { relaysToServers } from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { relayHostsFeed } from '../../worktree/execution-hosts/relay-hosts-feed'
import { sessionTerminalClientFocusResult } from '../session/mobile-session-terminal-operations'
import {
  buildDirectHostCandidate,
  collectRelayedHostCandidates,
  executeMobileClientFocusRequest,
  executeMobileTerminalLink,
  probeAndRecordDirectHostIdentity,
  type CollectedMobileHostCandidates
} from './mobile-terminal-focus-execution'
import type {
  MobileTerminalDirectHostCandidate,
  MobileTerminalHostPlace
} from './mobile-terminal-link-target'

async function collectMobileHostCandidates(
  allClients: readonly { hostId: string; client: RpcClient }[],
  deadline?: number
): Promise<CollectedMobileHostCandidates> {
  const clientsByHostId = new Map(allClients.map((entry) => [entry.hostId, entry.client]))
  const catalog = await loadHostCatalog().catch(() => [])
  const profiles = sortHostsByLastConnected(selectConnectableHostProfiles(catalog))
  const directHosts: MobileTerminalDirectHostCandidate[] = []
  const seenHostIds = new Set<string>()

  for (const profile of profiles) {
    seenHostIds.add(profile.id)
    const client = clientsByHostId.get(profile.id)
    const liveStatus =
      client?.getState() === 'connected' ? connectionHostStatus(client)?.status : undefined
    directHosts.push(
      buildDirectHostCandidate({
        hostId: profile.id,
        name: profile.name,
        liveStatus,
        liveStatusEpoch: liveStatus && client ? directConnectionEpoch(client) : null,
        recorded: readHostDescriptor(profile.id),
        recordedInstallationId: readRecordedHostInstallation(profile.id),
        profile
      })
    )
  }
  for (const entry of allClients) {
    if (seenHostIds.has(entry.hostId)) {
      continue
    }
    const liveStatus =
      entry.client.getState() === 'connected'
        ? connectionHostStatus(entry.client)?.status
        : undefined
    directHosts.push(
      buildDirectHostCandidate({
        hostId: entry.hostId,
        liveStatus,
        liveStatusEpoch: liveStatus ? directConnectionEpoch(entry.client) : null,
        recorded: readHostDescriptor(entry.hostId),
        recordedInstallationId: readRecordedHostInstallation(entry.hostId)
      })
    )
  }

  const relayClients = allClients.flatMap(({ hostId, client }) => {
    const status = connectionHostStatus(client)?.status
    const capabilities = status?.capabilities ?? []
    if (client.getState() !== 'connected' || !relaysToServers(client, capabilities)) {
      return []
    }
    const feed = relayHostsFeed(client)
    return [{ hostId, readAll: () => feed.readAll() }]
  })
  const { relayedHosts, pendingRelayReads, failedRelayReadCount } =
    await collectRelayedHostCandidates({ relayClients, deadline })

  return {
    directHosts,
    relayedHosts,
    clientsByHostId,
    pendingRelayReads,
    failedRelayReadCount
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
  const linkAbortRef = useRef<AbortController | null>(null)

  const navigateToPlace = useCallback(
    (
      place: MobileTerminalHostPlace,
      worktreeId: string,
      paneKey?: string,
      options?: HostStackNavigationOptions
    ): Promise<boolean> =>
      openMobileSession(
        {
          hostId: place.hostId,
          worktreeId,
          ...(paneKey ? { paneKey } : {}),
          ...(place.executionHost && place.executionHost !== LOCAL_EXECUTION_HOST_ID
            ? { executionHost: place.executionHost }
            : {})
        },
        options
      ),
    [openMobileSession]
  )

  const handleLink = useCallback(
    async (link: PendingMobileTerminalLink) => {
      const generation = ++linkGenerationRef.current
      linkAbortRef.current?.abort()
      const linkAbort = new AbortController()
      linkAbortRef.current = linkAbort
      const isCurrent = (): boolean =>
        linkGenerationRef.current === generation && !linkAbort.signal.aborted
      try {
        const result = await executeMobileTerminalLink({
          link,
          isCurrent,
          signal: linkAbort.signal,
          rpcClients,
          collectCandidates: collectMobileHostCandidates,
          probeHostIdentity: (hostId, client, deadline) =>
            probeAndRecordDirectHostIdentity(
              hostId,
              client,
              deadline,
              isCurrent,
              recordHostDescriptorFromStatus
            ),
          navigateToPlace
        })
        if (result.kind === 'ambiguous') {
          Alert.alert(
            t('bots.terminalLink.title', 'Terminal unavailable'),
            t(
              'bots.terminalLink.ambiguousEnvironment',
              'Multiple paired servers match "{{environment}}".',
              { environment: result.environment }
            )
          )
        } else if (result.kind === 'missing') {
          Alert.alert(
            t('bots.terminalLink.title', 'Terminal unavailable'),
            t(
              'bots.terminalLink.unknownEnvironment',
              'Server "{{environment}}" is not paired on this device.',
              { environment: result.environment }
            )
          )
        } else if (result.kind === 'unavailable') {
          Alert.alert(
            t('bots.terminalLink.title', 'Terminal unavailable'),
            t(
              'bots.terminalLink.unavailable',
              'Terminal is no longer running or its host is unreachable.'
            )
          )
        }
      } finally {
        if (linkAbortRef.current === linkAbort) {
          linkAbortRef.current = null
        }
        clearPendingMobileTerminalLink(link.id)
      }
    },
    [navigateToPlace, rpcClients, t]
  )

  useEffect(
    () => () => {
      linkGenerationRef.current += 1
      linkAbortRef.current?.abort()
      linkAbortRef.current = null
    },
    []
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
        navigated = await executeMobileClientFocusRequest({
          originHostId,
          originClient,
          target,
          rpcClients,
          collectCandidates: collectMobileHostCandidates,
          probeHostIdentity: (hostId, client, deadline) =>
            probeAndRecordDirectHostIdentity(
              hostId,
              client,
              deadline,
              () => Date.now() < deadline,
              recordHostDescriptorFromStatus
            ),
          navigateToPlace
        })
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
