import { awaitGitHubChange } from '@/lib/bots/connectors/bot-github-state'
import {
  openConnectorPageByDefault,
  openConnectorPageIn
} from '@/lib/bots/connectors/connector-page-browser-open'
import type { ConnectorBrowser } from '@/lib/bots/connectors/connector-page-browser-policy'
import type { BotRef } from '@/lib/bot-hosts'

/** Opens GitHub when the add-access flow hands off directly to the install page. */
export async function openGitHubInstallPage(
  bot: BotRef,
  url: string,
  destination?: ConnectorBrowser
): Promise<void> {
  const opening = destination
    ? openConnectorPageIn(destination, bot, url, new AbortController().signal)
    : openConnectorPageByDefault('cloud', bot, url)
  if (await opening) {
    awaitGitHubChange(bot.hostId)
  }
}
