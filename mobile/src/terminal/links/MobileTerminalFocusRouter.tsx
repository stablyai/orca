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
import { connectionHostStatus } from '../../query/host-status-query'
import { useOpenMobileSession } from '../../session/use-open-mobile-session'
import { useRpcClientContext } from '../../transport/connection/client-context'
import { subscribeSharedClientEvents } from '../../transport/connection/shared-client-events'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { relaysToServers } from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { relayHostsFeed } from '../../worktree/execution-hosts/relay-hosts-feed'
import { sessionTerminalClientFocusResult } from '../session/mobile-session-terminal-operations'
import {
  buildDirectHostCandidate,
  DEADLINE_EXCEEDED,
  executeMobileClientFocusRequest,
  executeMobileTerminalLink,
  probeDirectHostIdentity,
  raceWithDeadline,
  type CollectedMobileHostCandidates,
  type ProbedDirectHostIdentity
} from './mobile-terminal-focus-execution'
import type {
  MobileTerminalDirectHostCandidate,
  MobileTerminalHostPlace,
  MobileTerminalRelayedHostCandidate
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
        recorded: readHostDescriptor(entry.hostId),
        recordedInstallationId: readRecordedHostInstallation(entry.hostId)
      })
    )
  }

  const relayedHosts: MobileTerminalRelayedHostCandidate[] = []
  const remainingMs = deadline !== undefined ? deadline - Date.now() : Number.POSITIVE_INFINITY
  if (remainingMs > 0) {
    // Bound relay discovery within half the remaining request budget so a slow relay cannot starve direct acquisition.
    const relayDeadline =
      deadline !== undefined
        ? Math.min(deadline, Date.now() + Math.max(1, Math.floor(remainingMs / 2)))
        : undefined
    await Promise.all(
      allClients.map(async ({ hostId, client }) => {
        const status = connectionHostStatus(client)?.status
        const capabilities = status?.capabilities ?? []
        if (client.getState() !== 'connected' || !relaysToServers(client, capabilities)) {
          return
        }
        const feed = relayHostsFeed(client)
        const readPromise = feed.readAll().catch(() => null)
        const hosts =
          relayDeadline !== undefined
            ? await raceWithDeadline(readPromise, relayDeadline)
            : await readPromise
        if (!hosts || hosts === DEADLINE_EXCEEDED) {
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
  }

  return { directHosts, relayedHosts, clientsByHostId }
}

function probeAndRecordDirectHostIdentity(
  hostId: string,
  client: RpcClient,
  deadline: number
): Promise<ProbedDirectHostIdentity | null> {
  return probeDirectHostIdentity(hostId, client, deadline, (status) => {
    recordHostDescriptorFromStatus(hostId, status)
  })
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
        const result = await executeMobileTerminalLink({
          link,
          isCurrent,
          rpcClients,
          collectCandidates: collectMobileHostCandidates,
          probeHostIdentity: probeAndRecordDirectHostIdentity,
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
        navigated = await executeMobileClientFocusRequest({
          originHostId,
          originClient,
          target,
          rpcClients,
          collectCandidates: collectMobileHostCandidates,
          probeHostIdentity: probeAndRecordDirectHostIdentity,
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
