// What a connect trip's link changes on the host: its linked accounts, and the source's own state.
import type { ConnectorConnectSource } from '#shared/connectors/connector-cloud-contract'
import type { ConnectorLinkedAccount } from '#shared/connectors/connector-connect-result'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { isSharedBotHost } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { refreshBotDiscord } from '@/lib/bots/connectors/bot-discord-state'
import { refreshBotGitHub } from '@/lib/bots/connectors/bot-github-state'
import { refreshBotLinear } from '@/lib/bots/connectors/bot-linear-state'
import { refreshBotTeams } from '@/lib/bots/connectors/bot-teams-state'
import { refreshConnectorLinks } from '@/lib/bots/connectors/connector-links-state'

const REFRESH: Record<
  ConnectorConnectSource,
  (hostId: ExecutionHostId, link?: ConnectorLinkedAccount) => Promise<unknown>
> = {
  linear: (hostId) => Promise.all([refreshBotLinear(hostId), refreshConnectorLinks(hostId)]),
  github: (hostId) => Promise.all([refreshBotGitHub(hostId), refreshConnectorLinks(hostId)]),
  slack: (hostId) => refreshConnectorLinks(hostId),
  discord: (hostId) => Promise.all([refreshBotDiscord(hostId), refreshConnectorLinks(hostId)]),
  teams: (hostId, link) =>
    Promise.all([
      // The owner's list, which a teammate's window may not read.
      !isSharedBotHost(hostId) && refreshConnectorLinks(hostId),
      link?.teamsSetup && refreshBotTeams({ hostId, id: link.teamsSetup.botId })
    ])
}

export function refreshAfterConnectorConnect(
  source: ConnectorConnectSource,
  hostId: ExecutionHostId,
  link?: ConnectorLinkedAccount
): Promise<unknown> {
  return REFRESH[source](hostId, link)
}
