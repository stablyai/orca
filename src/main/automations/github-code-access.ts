// Events GitHub sends only to an app that may read code, which each account approves for itself.
import type { AutomationEventTrigger } from '#shared/automation-event-triggers'
import { needsReleases } from '#shared/automation-github-triggers'
import type { ConnectorGitHubState } from '#shared/connector-bot-github-contract'
import type { Bot } from '#shared/bot-types'

/**
 * Refuses a new rule that would never start because an account it listens in hasn't let the app read
 * code, with the page that changes it; not known now counts as not approved. One saved for the same
 * event and places stays. In English as every refusal here: only a bot or a terminal writes rules.
 */
export async function assertCodeAccess(
  latest: () => Promise<ConnectorGitHubState | null>,
  bot: Pick<Bot, 'github'>,
  on: readonly AutomationEventTrigger[] | undefined,
  saved: readonly AutomationEventTrigger[] = []
): Promise<void> {
  const listensTo = (rule: AutomationEventTrigger) =>
    JSON.stringify([rule.id, rule.event, 'in' in rule ? rule.in : null])
  const kept = new Set(saved.map(listensTo))
  const rules = (on ?? []).filter((rule) => needsReleases(rule) && !kept.has(listensTo(rule)))
  if (rules.length === 0) {
    return
  }
  const state = await latest()
  if (!state) {
    throw new Error(
      "Nothing was saved: Orca couldn't check just now whether its GitHub app may read code there. Try again in a moment."
    )
  }
  const removed = bot.github?.removedInstallationIds ?? []
  // Not by the linked account: a bot's own computer in the cloud is told its installations without one.
  const all = state.installations.filter((entry) => !removed.includes(entry.installationId))
  for (const rule of rules) {
    const places = 'in' in rule ? (rule.in ?? []) : []
    // A ref (github:<installation>:<repo>), or owner/name where no cloud could look it up.
    const heard = places.map((place) => {
      const [owner, id] = [place.split('/')[0]?.toLowerCase(), place.split(':')[1]]
      return all.find((at) => at.installationId === id || at.accountLogin.toLowerCase() === owner)
    })
    const needed = places.length > 0 ? heard : all
    if (needed.length === 0 || needed.includes(undefined)) {
      throw new Error(
        `Nothing was saved: this bot isn't on the GitHub account github.${rule.event} would come from. Add the account in the bot's GitHub settings, or install the Orca GitHub app there: ${state.installUrl}`
      )
    }
    const missing = needed.find((entry) => !entry?.codeAccess)
    if (missing) {
      throw new Error(
        `Nothing was saved: github.${rule.event} can start only after an owner of ${missing.accountLogin} lets the Orca GitHub app read code ("Contents"), at ${missing.settingsUrl ?? state.installUrl}.`
      )
    }
  }
}
