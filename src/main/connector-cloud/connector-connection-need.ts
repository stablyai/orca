// Whether this host holds the connector connection: only a host the cloud can bring work to does.
import { teamSharingOn } from '../bots/team-share/team-sharing-switch'
import { botHasConnectorForAccount } from '../../shared/bot-link-owners'
import type { Bot } from '../../shared/bot-types'
import type { ConnectorTrigger } from '../../shared/connectors/connector-cloud-contract'

/** A bot on Slack, Linear or GitHub or shared with people (sharing on), or a webhook rule the hello
 *  lists; other home-chat-only bots hear nothing. */
export function hostNeedsConnector(
  bots: readonly Pick<
    Bot,
    'slack' | 'slackApps' | 'linear' | 'linearWorkspaces' | 'github' | 'shares'
  >[],
  triggers: readonly Pick<ConnectorTrigger, 'source'>[],
  accountUserId: string | null
): boolean {
  return (
    bots.some(
      (bot) =>
        botHasConnectorForAccount(bot, accountUserId) ||
        (teamSharingOn() && (bot.shares?.length ?? 0) > 0)
    ) || triggers.some((trigger) => trigger.source === 'webhook')
  )
}
