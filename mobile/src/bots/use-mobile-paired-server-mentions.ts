// Cross-host `@` bot discovery on mobile: outbound relayed servers when viewing a paired computer,
// and paired client hosts when viewing a relayed or directly-paired server. Zero work while `@` is closed.
import { useEffect, useMemo, useState } from 'react'
import type { ExecutionHostId } from '../../../src/shared/execution-host/execution-host'
import { botTemplateText } from '../../../src/shared/bots/bot-template-text'
import { useOptionalHostProtocolGates } from '../components/host-connection/host-protocol-gates-context'
import { loadHostCatalog } from '../host-catalog/host-store'
import type { HostCatalogEntry } from '../host-catalog/host-profile'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useOptionalRpcClientContext } from '../transport/connection/client-context'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { relaysToServers } from '../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { useRelayHosts } from '../worktree/execution-hosts/relay-hosts-feed'
import { botRoster } from './bot-group-operations'
import { mobileBotAvatarSource } from './host-bot-row-facts'
import { hasHostBotsEntry, useHostBotsEntries } from './host-bot-store'
import { hostBotsKey, readHostBots } from './host-bots-read'
import {
  discoverPairedClients,
  fingerprintPublicKeyB64,
  resetMobilePairedServerMentionsCacheForTests,
  type ResolvedClientHost
} from './mobile-paired-server-pairing-cache'
import type { MentionBot } from '../session/native-chat/composer/menus/use-mobile-native-chat-mention-bots'

export { fingerprintPublicKeyB64, resetMobilePairedServerMentionsCacheForTests }

const NO_CAPABILITIES: readonly string[] = []
const NO_CATALOG: HostCatalogEntry[] = []
const NO_BOTS: readonly MentionBot[] = []

type DiscoveryState = {
  activeInstallationId: string | null
  clientHosts: readonly ResolvedClientHost[]
  purposesByHost: ReadonlyMap<string, ReadonlyMap<string, string>>
}

const EMPTY_DISCOVERY: DiscoveryState = {
  activeInstallationId: null,
  clientHosts: [],
  purposesByHost: new Map()
}

async function fetchCrossHostPurposes(
  targets: ReadonlyMap<string, RpcClient>
): Promise<ReadonlyMap<string, ReadonlyMap<string, string>>> {
  const settled = await Promise.all(
    [...targets.entries()].map(async ([targetKey, targetClient]) => {
      try {
        const { bots: roster } = botRoster.interpret(
          await botRoster.request(targetClient, { withoutChats: true })
        )
        return [
          targetKey,
          new Map(roster.flatMap((b) => (b.specialty ? [[b.id, b.specialty] as const] : [])))
        ] as const
      } catch {
        return [targetKey, null] as const
      }
    })
  )
  const map = new Map<string, ReadonlyMap<string, string>>()
  for (const [targetKey, purposes] of settled) {
    if (purposes && purposes.size > 0) {
      map.set(targetKey, purposes)
    }
  }
  return map
}

export function useMobilePairedServerMentions(input: {
  open: boolean
  enabled: boolean
  client: RpcClient | null
  hostKey: string | null
  pairedHostId: string | null
  executionHost?: ExecutionHostId
}): readonly MentionBot[] {
  const { open, enabled, client, hostKey, pairedHostId, executionHost } = input
  const active = open && enabled && hostKey !== null && pairedHostId !== null
  const activeEnvId = executionHost?.startsWith('runtime:')
    ? executionHost.slice('runtime:'.length)
    : null
  const rpcContext = useOptionalRpcClientContext()
  const hostCapabilities = useOptionalHostProtocolGates()?.hostCapabilities ?? NO_CAPABILITIES
  const t = useMobileTranslation()
  const allHostBots = useHostBotsEntries()

  const pairedClient = useMemo(() => {
    if (!pairedHostId) {
      return null
    }
    if (!activeEnvId) {
      return client
    }
    const fromContext = rpcContext
      ?.getAllClients()
      .find((entry) => entry.hostId === pairedHostId)?.client
    return fromContext ?? client?.requestRoute?.(undefined)?.intermediary ?? null
  }, [pairedHostId, activeEnvId, client, rpcContext])

  const wantRelays =
    active && pairedClient !== null && relaysToServers(pairedClient, hostCapabilities)
  const relayHosts = useRelayHosts(wantRelays ? pairedClient : null, hostCapabilities, 'all')

  const [discovery, setDiscovery] = useState<DiscoveryState>(EMPTY_DISCOVERY)

  useEffect(() => {
    if (!active || !hostKey || !pairedHostId) {
      setDiscovery(EMPTY_DISCOVERY)
      return
    }
    let live = true

    const run = async (): Promise<void> => {
      const catalog = await loadHostCatalog().catch(() => NO_CATALOG)
      if (!live) {
        return
      }
      const { activeInstallationId, clientHosts, fetchTargets } = await discoverPairedClients({
        hostKey,
        pairedHostId,
        activeEnvId,
        client,
        pairedClient,
        relayHosts,
        allClients: rpcContext?.getAllClients() ?? [],
        catalog
      })
      if (!live) {
        return
      }
      setDiscovery((current) => ({
        activeInstallationId,
        clientHosts,
        purposesByHost: current.purposesByHost
      }))
      for (const [targetKey, targetClient] of fetchTargets) {
        if (!hasHostBotsEntry(targetKey)) {
          void readHostBots(targetClient, targetKey)
        }
      }
      const purposesByHost = await fetchCrossHostPurposes(fetchTargets)
      if (live) {
        setDiscovery({ activeInstallationId, clientHosts, purposesByHost })
      }
    }

    void run()
    return () => {
      live = false
    }
  }, [active, hostKey, pairedHostId, activeEnvId, client, pairedClient, relayHosts, rpcContext])

  return useMemo(() => {
    if (!active || !hostKey || !pairedHostId) {
      return NO_BOTS
    }
    const seenHostKeys = new Set<string>([hostKey])
    const seenInstallations = new Set<string>(
      discovery.activeInstallationId ? [discovery.activeInstallationId] : []
    )
    const result: MentionBot[] = []
    const appendHost = (
      targetHostKey: string,
      meta: { server?: string; client?: string; hostLabel: string; hostOffline?: boolean }
    ) => {
      const listed = allHostBots.get(targetHostKey)?.bots
      if (!listed?.length) {
        return
      }
      const purposes = discovery.purposesByHost.get(targetHostKey)
      for (const bot of listed) {
        const saved = purposes?.get(bot.id)
        const purpose = saved ? botTemplateText(saved, t) : undefined
        result.push({
          key: `${targetHostKey}\0${bot.id}`,
          id: bot.id,
          name: bot.name,
          avatar: mobileBotAvatarSource(bot),
          paused: bot.paused,
          own: false,
          ...meta,
          ...(purpose ? { purpose } : {})
        })
      }
    }

    if (!activeEnvId && relayHosts) {
      for (const server of relayHosts) {
        if (!server.hostId.startsWith('runtime:')) {
          continue
        }
        const serverKey = hostBotsKey(pairedHostId, server.hostId)
        if (
          seenHostKeys.has(serverKey) ||
          (server.installationId && seenInstallations.has(server.installationId))
        ) {
          continue
        }
        seenHostKeys.add(serverKey)
        if (server.installationId) {
          seenInstallations.add(server.installationId)
        }
        appendHost(serverKey, {
          server: server.hostId.slice('runtime:'.length),
          hostLabel: server.label,
          ...(server.relay !== 'ready' ? { hostOffline: true } : {})
        })
      }
    }

    for (const clientHost of discovery.clientHosts) {
      if (
        seenHostKeys.has(clientHost.hostKey) ||
        seenInstallations.has(clientHost.installationId)
      ) {
        continue
      }
      seenHostKeys.add(clientHost.hostKey)
      seenInstallations.add(clientHost.installationId)
      appendHost(clientHost.hostKey, {
        client: clientHost.installationId,
        hostLabel: clientHost.label,
        ...(clientHost.offline ? { hostOffline: true } : {})
      })
    }

    return result.length > 0 ? result : NO_BOTS
  }, [active, hostKey, pairedHostId, activeEnvId, relayHosts, discovery, allHostBots, t])
}
