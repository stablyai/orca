import { useCallback, useSyncExternalStore } from 'react'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'
import type { BotOfferDestination } from '#shared/bots/create/bot-proposal'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { MobileRelayHost } from '#shared/remote-runtime/relay/mobile-relay-hosts-contract'
import {
  mobileAgentHostKey,
  UNRESOLVED_MOBILE_AGENT_HOST
} from '../../../../agents/mobile-agent-host-context'
import {
  isHostPairingRefused,
  useDirectPairingInstallations,
  type DirectPairing
} from '../../../../host-descriptors/direct-pairing-installations'
import { readViewBase } from '../../../../query/host-read-client'
import { connectionHostStatus } from '../../../../query/host-status-query'
import { useOptionalRpcClientContext } from '../../../../transport/connection/rpc-client-context-contract'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { relayHostsFeed } from '../../../../worktree/execution-hosts/relay-hosts-feed'
import { useMobileBotCardHost } from './mobile-bot-card-host'

type MobileRelayedServerGroup = {
  pairedHostId: string
  servers: readonly Pick<MobileRelayHost, 'hostId' | 'installationId'>[]
}

/** Resolves a remote bot offer's destination installation to its mobile agent cache scope, or fails closed. */
export function resolveMobileBotOfferDestinationHostScope(args: {
  destinationInstallationId: string | null | undefined
  directPairings?: ReadonlyMap<string, Pick<DirectPairing, 'installationId'>>
  clientInstallations?: readonly { hostId: string; installationId?: string | null }[]
  activePairedHostId?: string | null
  relayedServers?: readonly MobileRelayedServerGroup[]
}): string {
  const target = args.destinationInstallationId?.trim()
  if (!target) {
    return UNRESOLVED_MOBILE_AGENT_HOST
  }

  const directByHost = new Map<string, string | null>()
  if (args.directPairings) {
    for (const [hostId, pairing] of args.directPairings) {
      directByHost.set(hostId, pairing.installationId?.trim() || null)
    }
  }
  if (args.clientInstallations) {
    for (const entry of args.clientInstallations) {
      const id = entry.installationId?.trim() || null
      if (id) {
        directByHost.set(entry.hostId, id)
      }
    }
  }

  const directMatches: string[] = []
  for (const [hostId, installationId] of directByHost) {
    if (installationId === target) {
      const scope = mobileAgentHostKey(hostId)
      if (scope) {
        directMatches.push(scope)
      }
    }
  }
  if (directMatches.length === 1) {
    return directMatches[0]!
  }
  if (directMatches.length > 1) {
    return UNRESOLVED_MOBILE_AGENT_HOST
  }

  const activeMatches = new Set<string>()
  const otherMatches = new Set<string>()
  for (const group of args.relayedServers ?? []) {
    const bucket =
      args.activePairedHostId && group.pairedHostId === args.activePairedHostId
        ? activeMatches
        : otherMatches
    for (const server of group.servers) {
      if (server.installationId?.trim() === target) {
        const scope = mobileAgentHostKey(group.pairedHostId, server.hostId)
        if (scope) {
          bucket.add(scope)
        }
      }
    }
  }
  if (activeMatches.size === 1) {
    return [...activeMatches][0]!
  }
  if (activeMatches.size > 1) {
    return UNRESOLVED_MOBILE_AGENT_HOST
  }
  if (otherMatches.size === 1) {
    return [...otherMatches][0]!
  }
  return UNRESOLVED_MOBILE_AGENT_HOST
}

function desktopClientForBotCardHost(
  host: ReturnType<typeof useMobileBotCardHost>
): RpcClient | null {
  if (!host?.client) {
    return null
  }
  const intermediary = readViewBase(host.client).requestRoute?.(undefined)?.intermediary
  if (intermediary) {
    return intermediary
  }
  return !host.executionHost || host.executionHost === LOCAL_EXECUTION_HOST_ID ? host.client : null
}

/** Resolves a remote offer's destination computer scope without polling; returns undefined when there is no destination. */
export function useMobileBotOfferDestinationHostScope(destination: BotOfferDestination): string
export function useMobileBotOfferDestinationHostScope(
  destination: BotOfferDestination | undefined
): string | undefined
export function useMobileBotOfferDestinationHostScope(
  destination: BotOfferDestination | undefined
): string | undefined {
  const host = useMobileBotCardHost()
  const rpcCtx = useOptionalRpcClientContext()
  const directPairings = useDirectPairingInstallations()
  const hostDesktopClient = desktopClientForBotCardHost(host)
  const hasDestination = destination !== undefined
  const installationId = destination?.installationId

  const subscribe = useCallback(
    (onChange: () => void) => {
      if (!hasDestination) {
        return subscribeToNothing()
      }
      const feedStops = new Map<RpcClient, () => void>()
      const syncFeeds = () => {
        const nextClients = new Set<RpcClient>()
        if (hostDesktopClient) {
          nextClients.add(readViewBase(hostDesktopClient))
        }
        for (const entry of rpcCtx?.getAllClients() ?? []) {
          nextClients.add(readViewBase(entry.client))
        }
        for (const [client, stop] of feedStops) {
          if (!nextClients.has(client)) {
            stop()
            feedStops.delete(client)
          }
        }
        for (const client of nextClients) {
          if (!feedStops.has(client)) {
            feedStops.set(client, relayHostsFeed(client).observe(onChange))
          }
        }
      }
      syncFeeds()
      const stopHosts = rpcCtx?.subscribeAllHosts(() => {
        syncFeeds()
        onChange()
      })
      return () => {
        stopHosts?.()
        for (const stop of feedStops.values()) {
          stop()
        }
        feedStops.clear()
      }
    },
    [hasDestination, hostDesktopClient, rpcCtx]
  )

  const getSnapshot = useCallback((): string | undefined => {
    if (!hasDestination) {
      return undefined
    }
    const allClients = rpcCtx?.getAllClients() ?? []
    const clientInstallations: { hostId: string; installationId?: string | null }[] = []
    const seenClientHosts = new Set<string>()
    for (const entry of allClients) {
      if (isHostPairingRefused(entry.hostId)) {
        continue
      }
      seenClientHosts.add(entry.hostId)
      clientInstallations.push({
        hostId: entry.hostId,
        installationId: connectionHostStatus(entry.client)?.status.hostDescriptor?.installationId
      })
    }
    if (
      host?.pairedHostId &&
      hostDesktopClient &&
      !seenClientHosts.has(host.pairedHostId) &&
      !isHostPairingRefused(host.pairedHostId)
    ) {
      clientInstallations.push({
        hostId: host.pairedHostId,
        installationId:
          connectionHostStatus(hostDesktopClient)?.status.hostDescriptor?.installationId
      })
    }

    const relayedByHost = new Map<string, readonly MobileRelayHost[]>()
    const addRelayed = (pairedHostId: string, client: RpcClient | null | undefined) => {
      if (!client || relayedByHost.has(pairedHostId) || isHostPairingRefused(pairedHostId)) {
        return
      }
      const feed = relayHostsFeed(client)
      const servers = feed.getAllSnapshot() ?? feed.getLastReadSnapshot()
      if (servers && servers.length > 0) {
        relayedByHost.set(pairedHostId, servers)
      }
    }
    if (host?.pairedHostId) {
      addRelayed(host.pairedHostId, hostDesktopClient)
    }
    for (const entry of allClients) {
      addRelayed(entry.hostId, entry.client)
    }

    return resolveMobileBotOfferDestinationHostScope({
      destinationInstallationId: installationId,
      directPairings,
      clientInstallations,
      activePairedHostId: host?.pairedHostId,
      relayedServers: [...relayedByHost].map(([pairedHostId, servers]) => ({
        pairedHostId,
        servers
      }))
    })
  }, [
    hasDestination,
    installationId,
    directPairings,
    host?.pairedHostId,
    hostDesktopClient,
    rpcCtx
  ])

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}
