// The line a pull request watch's run prompt ends with: the command that watches it again, declaring
// with --heard the CI and conflict state this run already has, so the new wait doesn't wake on it.
import type { Automation } from '../../shared/automations/automation-definition'
import type { AutomationRunEvent } from '../../shared/automation-event-triggers'
import { encodeHeardToken, heardAfterRun, isPrStateEvent } from '../../shared/automation-wait-heard'
import { parseGitHubPrRefOrLink } from '../../shared/bots/bot-items'
import { BOT_ORCA_CLI } from '../bots/bot-preamble'

/** The pull request as watch-pr takes it, from the wait's CI and conflict rules: the one the
 *  event came from, else the first; null when no rule names one. */
function watchedPr(automation: Pick<Automation, 'on'>, event: AutomationRunEvent | undefined) {
  const followed: string[] = []
  for (const rule of automation.on ?? []) {
    if (rule.source !== 'github' || !isPrStateEvent(rule) || !rule.subject) {
      continue
    }
    const named = /^[\w.-]+\/[\w.-]+#\d+/.exec(rule.names?.[rule.subject] ?? '')?.[0]
    const pr = parseGitHubPrRefOrLink(rule.subject) ?? parseGitHubPrRefOrLink(named ?? '')
    if (pr) {
      followed.push(pr)
    }
  }
  const told = [event?.subject, event?.url].map((at) => parseGitHubPrRefOrLink(at ?? ''))
  return (
    followed.find((pr) => told.some((at) => at?.toLowerCase() === pr.toLowerCase())) ??
    followed[0] ??
    null
  )
}

/** Null unless the run is a bot's wait on a pull request it can name, with state to declare. */
export function watchAgainLine(
  automation: Pick<Automation, 'on' | 'once' | 'bot'>,
  event: AutomationRunEvent | undefined
): string | null {
  const heard = heardAfterRun(automation, event)
  if (!automation.once || !automation.bot || heard.length === 0) {
    return null
  }
  const pr = automation.on?.some((rule) => isPrStateEvent(rule)) && watchedPr(automation, event)
  if (!pr) {
    return null
  }
  const command = `${BOT_ORCA_CLI} automations watch-pr ${pr} --bot ${automation.bot.botId} --heard ${encodeHeardToken(heard)}`
  return `[Orca: to watch it again, run \`${command}\` (add --prompt or --for as you need); it won't wake on the CI or conflict state you already have.]`
}
