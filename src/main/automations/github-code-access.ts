// Events GitHub sends only to an app that may read code, which each account approves for itself.
import type { AutomationEventTrigger } from '#shared/automation-event-triggers'
import { needsReleases } from '#shared/automation-github-triggers'
import type { ConnectorGitHubInstallation } from '#shared/connector-bot-github-contract'
import type { Bot } from '#shared/bot-types'

/**
 * Refuses a new rule that would never start because an account it listens in hasn't let the app read
 * code; one nobody can say of counts as not approved. One saved for the same event and places stays.
 */
export async function assertCodeAccess(
  latest: () => Promise<readonly ConnectorGitHubInstallation[]>,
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
  const removed = bot.github?.removedInstallationIds ?? []
  const all = (await latest()).filter((entry) => !removed.includes(entry.installationId))
  for (const rule of rules) {
    const places = 'in' in rule ? (rule.in ?? []) : []
    // A ref (github:<installation>:<repo>), or owner/name where no cloud could look it up.
    const heard = places.map((place) => {
      const [owner, id] = [place.split('/')[0]?.toLowerCase(), place.split(':')[1]]
      return all.find((at) => at.installationId === id || at.accountLogin.toLowerCase() === owner)
    })
    const missing = (places.length > 0 ? heard : all.length > 0 ? all : [undefined]).filter(
      (entry) => !entry?.codeAccess
    )
    if (missing.length > 0) {
      const account = missing[0]?.accountLogin ?? 'the GitHub account'
      const page = missing[0]?.settingsUrl ?? "GitHub's settings for installed apps"
      throw new Error(
        `Nothing was saved: github.${rule.event} can start only after an owner of ${account} lets the Orca GitHub app read code ("Contents"), at ${page}.`
      )
    }
  }
}
