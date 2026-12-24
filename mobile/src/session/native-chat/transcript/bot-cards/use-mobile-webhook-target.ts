// Resolves the RPC client and bot name for a MobileWebhookSetupCard: the chat's own host for local
// saves, or the target paired server recorded on `host` for cross-host `--environment <remote>` saves.
import { useMemo } from 'react'
import type { AgentJournalAutomationSavedHost } from '../../../../../../src/shared/agent-journal-orca-card-items'
import { toRuntimeExecutionHostId } from '../../../../../../src/shared/execution-host/execution-host'
import type { MobileRelayHost } from '../../../../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import { useOptionalHostProtocolGates } from '../../../../components/host-connection/host-protocol-gates-context'
import {
  useDirectPairingInstallations,
  type DirectPairing
} from '../../../../host-descriptors/direct-pairing-installations'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { rpcClientForExecutionHost } from '../../../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import {
  useRelayHosts,
  useRelayHostsInitialReadFailed
} from '../../../../worktree/execution-hosts/relay-hosts-feed'
import { useMobileBotCardHost } from './mobile-bot-card-host'

export type MobileWebhookTarget = {
  client: RpcClient | null
  botName: string
  /** True when the remote target host is known offline, not ready, or not paired on this device. */
  offline: boolean
  /** True while the relay host list is still loading for a remote card. */
  loading: boolean
}

export function resolveMobileWebhookRemoteTarget(args: {
  remoteHost: AgentJournalAutomationSavedHost
  pairedHostId: string
  pairedHostClient: RpcClient | null
  hostCapabilities: readonly string[]
  directPairings: ReadonlyMap<string, DirectPairing>
  directClients?: readonly { hostId: string; client: RpcClient }[]
  relayHosts: readonly MobileRelayHost[] | null
  relayDiscoveryFailed?: boolean
  chatBotName: string
}): MobileWebhookTarget {
  const {
    remoteHost,
    pairedHostId,
    pairedHostClient,
    hostCapabilities,
    directPairings,
    directClients,
    relayHosts,
    relayDiscoveryFailed = false,
    chatBotName
  } = args
  const botName = remoteHost.botName ?? remoteHost.label ?? chatBotName
  if (remoteHost.installationId) {
    const pairedInstallationId = directPairings.get(pairedHostId)?.installationId
    if (
      pairedHostClient?.getState() === 'connected' &&
      pairedInstallationId === remoteHost.installationId
    ) {
      return {
        client: pairedHostClient,
        botName,
        offline: false,
        loading: false
      }
    }
    if (directClients) {
      for (const [hostId, pairing] of directPairings) {
        if (pairing.installationId !== remoteHost.installationId) {
          continue
        }
        const match = directClients.find(
          (entry) => entry.hostId === hostId && entry.client.getState() === 'connected'
        )
        if (match) {
          return {
            client: match.client,
            botName,
            offline: false,
            loading: false
          }
        }
      }
    }
  }
  if (pairedHostClient?.getState() !== 'connected') {
    return { client: null, botName, offline: true, loading: false }
  }
  if (relayHosts === null) {
    return relayDiscoveryFailed
      ? { client: null, botName, offline: true, loading: false }
      : { client: null, botName, offline: false, loading: true }
  }
  const byInstallation = remoteHost.installationId
    ? relayHosts.filter((entry) => entry.installationId === remoteHost.installationId)
    : []
  const matched =
    byInstallation.length === 1
      ? byInstallation[0]
      : remoteHost.environmentId
        ? relayHosts.find(
            (entry) => entry.hostId === toRuntimeExecutionHostId(remoteHost.environmentId!)
          )
        : undefined
  if (!matched || matched.relay !== 'ready') {
    return { client: null, botName, offline: true, loading: false }
  }
  const scoped = rpcClientForExecutionHost(pairedHostClient, hostCapabilities, matched.hostId)
  if (!scoped) {
    return { client: null, botName, offline: true, loading: false }
  }
  return {
    client: scoped,
    botName,
    offline: false,
    loading: false
  }
}

export function useMobileWebhookTarget(
  remoteHost: AgentJournalAutomationSavedHost | undefined,
  chatBotName: string
): MobileWebhookTarget {
  const cardHost = useMobileBotCardHost()
  const pairedHostClient =
    cardHost?.pairedHostClient ?? (cardHost?.executionHost ? null : (cardHost?.client ?? null))
  const hostCapabilities = useOptionalHostProtocolGates()?.hostCapabilities ?? []
  const relayHosts = useRelayHosts(remoteHost ? pairedHostClient : null, hostCapabilities, 'all')
  const relayDiscoveryFailed = useRelayHostsInitialReadFailed(
    remoteHost ? pairedHostClient : null,
    hostCapabilities
  )
  const directPairings = useDirectPairingInstallations()
  return useMemo(() => {
    if (!remoteHost) {
      return {
        client: cardHost?.client ?? null,
        botName: chatBotName,
        offline: false,
        loading: false
      }
    }
    return resolveMobileWebhookRemoteTarget({
      remoteHost,
      pairedHostId: cardHost?.pairedHostId ?? '',
      pairedHostClient,
      hostCapabilities,
      directPairings,
      directClients: cardHost?.getAllClients?.(),
      relayHosts,
      relayDiscoveryFailed,
      chatBotName
    })
  }, [
    remoteHost,
    cardHost,
    chatBotName,
    pairedHostClient,
    hostCapabilities,
    directPairings,
    relayHosts,
    relayDiscoveryFailed
  ])
}
