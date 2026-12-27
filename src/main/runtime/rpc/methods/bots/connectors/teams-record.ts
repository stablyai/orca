// Saves the Microsoft companies the cloud says a bot's Teams app is in, so they outlive a restart.
import type { ConnectorBotTeamsCompany } from '#shared/connector-bot-teams-contract'
import {
  BOT_MAX_CONNECTOR_WORKSPACES,
  botTeamsCompanies,
  type Bot,
  type BotTeamsLink
} from '#shared/bot-types'
import type { OrcaRuntimeService } from '../../../../orca-runtime'

type TeamsRecordChange =
  /** `before`: the bot as it was when the state was asked for. */
  { seen: readonly ConnectorBotTeamsCompany[]; before: Bot } | { remove: string }

// A company the answer leaves out stays, with its people: only Disconnect takes one off.
function withSeen(bot: Bot, seen: readonly ConnectorBotTeamsCompany[], before: Bot) {
  const next = new Map(botTeamsCompanies(bot).map((link) => [link.companyId, link]))
  const had = new Set(botTeamsCompanies(before).map((link) => link.companyId))
  let changed = false
  for (const { companyId, state, since } of seen) {
    const saved = next.get(companyId)
    const link: BotTeamsLink = { ...saved, companyId, state, since }
    // Disconnected while the answer was on its way, already saved, or an older answer landing late.
    const stale = saved
      ? since < saved.since || (since === saved.since && state === saved.state)
      : had.has(companyId) || next.size >= BOT_MAX_CONNECTOR_WORKSPACES
    if (!stale) {
      next.set(companyId, link)
      changed = true
    }
  }
  return changed ? { teamsCompanies: [...next.values()] } : null
}

/** False when it could not be saved, or the account changed since it was asked for. */
export async function recordTeams(
  runtime: Pick<OrcaRuntimeService, 'bots'>,
  botId: string,
  change: TeamsRecordChange,
  accountChanged: () => boolean
): Promise<boolean> {
  let current = true
  try {
    await runtime.bots.update(botId, (bot) => {
      if (accountChanged()) {
        current = false
        return null
      }
      if ('seen' in change) {
        return withSeen(bot, change.seen, change.before)
      }
      const kept = botTeamsCompanies(bot).filter((link) => link.companyId !== change.remove)
      return kept.length < botTeamsCompanies(bot).length ? { teamsCompanies: kept } : null
    })
    return current
  } catch (cause) {
    console.error('Failed to save an agent’s Teams state:', cause)
    return false
  }
}
