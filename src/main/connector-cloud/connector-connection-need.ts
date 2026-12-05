// Whether this host holds the connector connection: only a host the cloud can bring work to does.
import { teamSharingOn } from '../bots/team-share/team-sharing-switch'
import { botHasConnectorForAccount } from '../../shared/bot-link-owners'
import { botHasConnector, type Bot } from '../../shared/bot-types'
import type { ConnectorTrigger } from '../../shared/connectors/connector-cloud-contract'

/** A bot on Slack, Linear or GitHub or shared with people (sharing on), or a webhook rule the hello
 *  lists; other home-chat-only bots hear nothing. */
export function hostNeedsConnector(
  bots: readonly (Parameters<typeof botHasConnector>[0] & Pick<Bot, 'shares'>)[],
  triggers: readonly Pick<ConnectorTrigger, 'source'>[],
  accountUserId?: string | null
): boolean {
  const hasConnector = (bot: Parameters<typeof botHasConnector>[0]): boolean =>
    accountUserId === undefined
      ? botHasConnector(bot)
      : botHasConnectorForAccount(bot, accountUserId)
  return (
    bots.some((bot) => hasConnector(bot) || (teamSharingOn() && (bot.shares?.length ?? 0) > 0)) ||
    triggers.some((trigger) => trigger.source === 'webhook')
  )
}
