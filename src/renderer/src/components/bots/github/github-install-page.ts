import { awaitGitHubChange } from '@/lib/bot-github-state'
import { openConnectorPageByDefault } from '@/lib/connector-page-browser-open'
import type { BotRef } from '@/lib/bot-hosts'

/** Opens GitHub when the add-access flow hands off directly to the install page. */
export async function openGitHubInstallPage(bot: BotRef, url: string): Promise<void> {
  if (await openConnectorPageByDefault('cloud', bot, url)) {
    awaitGitHubChange(bot.hostId)
  }
}
