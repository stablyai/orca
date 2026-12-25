// A bot automation's GitHub places must be repositories its bot uses: one elsewhere would be saved and never run.
import {
  isConnectorTrigger,
  type AutomationEventTrigger,
  type AutomationRunEvent
} from '../../shared/automation-event-triggers'
import type { Bot } from '../../shared/bot-types'
import {
  botTakesGitHubRepo,
  gitHubRepoNotChosen,
  mergedGitHubRepo
} from '../../shared/bots/bot-github-repos'

const savedEventRepo = (event: AutomationRunEvent) =>
  mergedGitHubRepo([event.subject, event.place, event.url])

/** A saved event may start its bot again only while the bot still uses the repository it happened in. */
export function botTakesSavedEvent(bot: Pick<Bot, 'github'>, event: AutomationRunEvent): boolean {
  return event.source !== 'github' || botTakesGitHubRepo(bot, savedEventRepo(event))
}

export function assertBotTakesSavedEvent(
  bot: Pick<Bot, 'name' | 'github'>,
  event: AutomationRunEvent
): void {
  if (!botTakesSavedEvent(bot, event)) {
    const shown = savedEventRepo(event)?.fullName ?? event.place ?? event.subject ?? 'owner/name'
    throw new Error(gitHubRepoNotChosen(bot.name, shown))
  }
}

/** Throws, in words, on a GitHub rule's in= repository or subject outside the bot's chosen repositories. */
export function assertBotUsesGitHubRepos(
  bot: Pick<Bot, 'name' | 'github'>,
  rules: readonly AutomationEventTrigger[] | undefined
): void {
  for (const rule of rules ?? []) {
    if (!isConnectorTrigger(rule) || rule.source !== 'github') {
      continue
    }
    for (const value of [...(rule.in ?? []), ...(rule.subject ? [rule.subject] : [])]) {
      const name = rule.names?.[value]
      if (!botTakesGitHubRepo(bot, mergedGitHubRepo([value, name]))) {
        const shown = mergedGitHubRepo([name, value])?.fullName ?? name ?? value
        throw new Error(gitHubRepoNotChosen(bot.name, shown))
      }
    }
  }
}
