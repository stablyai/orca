import { useMemo } from 'react'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useReachableServerClients } from '../worktree/execution-hosts/use-reachable-server-clients'
import { reachableServerClients } from '../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { relayHostsFeed, useRelayHosts } from '../worktree/execution-hosts/relay-hosts-feed'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'

/** The relayed server an Automations screen acts on. One this phone also pairs with directly is
 *  left out of the listed servers, but an open selection keeps it, still reached through the desktop. */
export function useAutomationServer(args: {
  client: RpcClient | null
  hostCapabilities: readonly string[]
  authority: string
  active?: boolean
}) {
  const t = useMobileTranslation()
  const { client, hostCapabilities, authority, active = true } = args
  const { servers, serverClients } = useReachableServerClients(client, hostCapabilities, active)
  const listedServer = servers?.find((server) => server.hostId === authority)
  const all = useRelayHosts(
    active && authority !== 'paired' && !listedServer ? client : null,
    hostCapabilities,
    'all'
  )
  const hiddenServer = listedServer ? undefined : all?.find((server) => server.hostId === authority)
  const hiddenClient = useMemo(
    () =>
      hiddenServer
        ? (reachableServerClients(client, hostCapabilities, [hiddenServer]).get(
            hiddenServer.hostId
          ) ?? null)
        : null,
    // Scoped clients are cached per host, so a rebuild returns the same client and nothing reloads.
    [client, hostCapabilities, hiddenServer]
  )
  const selected = listedServer ?? hiddenServer
  // Only names the server while the desktop is away; a new list without it drops the name.
  const lastRead = client && authority !== 'paired' ? relayHostsFeed(client) : null
  const known =
    selected ?? lastRead?.getLastReadSnapshot()?.find((server) => server.hostId === authority)
  const unavailable = t('automations.mobile.unavailable', 'Unavailable')
  const options = [
    ...(authority !== 'paired' && !selected
      ? [
          {
            value: authority,
            label:
              known?.label ??
              t('automations.mobile.selectedServerUnavailable', 'Selected server (unavailable)'),
            subtitle: known && unavailable,
            disabled: true
          }
        ]
      : []),
    ...[...(hiddenServer ? [hiddenServer] : []), ...(servers ?? [])].map((server) => ({
      value: server.hostId,
      label: server.label,
      subtitle:
        server.relay === 'ready'
          ? undefined
          : server.relay === 'update-needed'
            ? t('automations.mobile.updateNeeded', 'Update needed')
            : unavailable,
      disabled: server.relay !== 'ready'
    }))
  ]
  const serverClient = listedServer
    ? (serverClients.get(listedServer.hostId) ?? null)
    : hiddenClient
  return {
    name: known?.label,
    options,
    client: serverClient,
    // Only once the list was read: until then the server is unknown, not down.
    down: serverClient === null && Boolean(listedServer ?? all)
  }
}
