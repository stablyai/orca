// Whether this host holds the connector connection: only a host the cloud can bring work to does.
import { teamSharingOn } from '../bots/team-share/team-sharing-switch'
import { botHasConnector, type Bot } from '#shared/bot-types'
import { botInvitedShares } from '#shared/bots/sharing/bot-view-only-shares'
import type { ConnectorTrigger } from '#shared/connectors/connector-cloud-contract'

/** A bot on Slack, Linear or GitHub or shared with people (sharing on), or a webhook rule the hello
 *  lists; other home-chat-only bots hear nothing. */
export function hostNeedsConnector(
  bots: readonly (Parameters<typeof botHasConnector>[0] & Pick<Bot, 'shares' | 'viewOnlyShares'>)[],
  triggers: readonly Pick<ConnectorTrigger, 'source'>[]
): boolean {
  return (
    bots.some(
      (bot) => botHasConnector(bot) || (teamSharingOn() && botInvitedShares(bot).length > 0)
    ) || triggers.some((trigger) => trigger.source === 'webhook')
  )
}
