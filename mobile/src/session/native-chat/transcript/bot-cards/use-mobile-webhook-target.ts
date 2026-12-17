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
import { useRelayHosts } from '../../../../worktree/execution-hosts/relay-hosts-feed'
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
  relayHosts: readonly MobileRelayHost[] | null
  chatBotName: string
}): MobileWebhookTarget {
  const {
    remoteHost,
    pairedHostId,
    pairedHostClient,
    hostCapabilities,
    directPairings,
    relayHosts,
    chatBotName
  } = args
  const botName = remoteHost.botName ?? remoteHost.label ?? chatBotName
  if (!pairedHostClient) {
    return { client: null, botName, offline: true, loading: false }
  }
  const pairedInstallationId = directPairings.get(pairedHostId)?.installationId
  if (
    remoteHost.installationId &&
    pairedInstallationId &&
    pairedInstallationId === remoteHost.installationId
  ) {
    return { client: pairedHostClient, botName, offline: false, loading: false }
  }
  if (relayHosts === null) {
    return { client: null, botName, offline: false, loading: true }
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
      relayHosts,
      chatBotName
    })
  }, [
    remoteHost,
    cardHost?.client,
    cardHost?.pairedHostId,
    chatBotName,
    pairedHostClient,
    hostCapabilities,
    directPairings,
    relayHosts
  ])
}
