// A bot automation's GitHub places must be repositories its bot uses: one elsewhere would be saved and never run.
import {
  isConnectorTrigger,
  type AutomationEventTrigger,
  type AutomationRunEvent
} from '../../shared/automation-event-triggers'
import type { Automation } from '../../shared/automations/automation-definition'
import type { ReadonlyAutomationRun } from '../../shared/automations/history/automation-run'
import type { Bot } from '../../shared/bot-types'
import {
  botTakesGitHubRepo,
  gitHubRepoNotChosen,
  mergedGitHubRepo
} from '../../shared/bots/connectors/bot-github-repos'

/** What a run, or its Couldn't start card, keeps of where its event happened. */
type SavedEvent = Pick<AutomationRunEvent, 'source' | 'repoId' | 'subject' | 'place' | 'url'>

const savedEventRepo = (event: SavedEvent) =>
  mergedGitHubRepo([
    event.repoId ? { repoId: event.repoId } : undefined,
    event.subject,
    event.place,
    event.url
  ])

/** A saved event may start its bot again only while the bot still uses the repository it happened in. */
export function botTakesSavedEvent(bot: Pick<Bot, 'github'>, event: SavedEvent): boolean {
  return event.source !== 'github' || botTakesGitHubRepo(bot, savedEventRepo(event))
}

/** Why the bot no longer takes a saved event, in words; null while it does. */
export function savedEventRefusal(
  bot: Pick<Bot, 'name' | 'github'>,
  event: SavedEvent | undefined
): string | null {
  if (!event || botTakesSavedEvent(bot, event)) {
    return null
  }
  const shown = savedEventRepo(event)?.fullName ?? event.place ?? event.subject ?? 'owner/name'
  return gitHubRepoNotChosen(bot.name, shown)
}

/**
 * A wait's runs without its failed starts on an event its bot no longer takes: those are not retried,
 * and hold back neither a newer event nor the deadline. They count again once the repository is back.
 */
export function onceRunsBotTakes<Run extends ReadonlyAutomationRun>(
  bots: readonly Pick<Bot, 'id' | 'github'>[],
  automation: Pick<Automation, 'bot'>,
  runs: readonly Run[]
): readonly Run[] {
  const bot = automation.bot && bots.find((entry) => entry.id === automation.bot?.botId)
  return bot?.github?.repos
    ? runs.filter(
        ({ trigger, retryableStartFailure, event }) =>
          !(trigger === 'event' && retryableStartFailure && event) || botTakesSavedEvent(bot, event)
      )
    : runs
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
