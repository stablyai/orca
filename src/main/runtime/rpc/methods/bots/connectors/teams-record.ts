// Saves the Microsoft companies the cloud says a bot's Teams app is in, so they outlive a restart.
import { outsideActiveRpcCall } from '../../../callers/active-call'
import type { ConnectorBotTeamsCompany } from '#shared/connector-bot-teams-contract'
import {
  BOT_MAX_CONNECTOR_WORKSPACES,
  botTeamsCompanies,
  type Bot,
  type BotTeamsLink
} from '#shared/bot-types'
import type { RuntimeBotsPart } from '../../../../agent-session/runtime-bots-part'

// Which disconnect took each bot's company off, so a state asked for before it never brings it back.
let disconnects = 0
const disconnectedAt = new Map<string, number>()
export const teamsDisconnects = (): number => disconnects

/** The companies of a state asked for at `asked` that were not disconnected since. */
const stillConnected = (
  botId: string,
  seen: readonly ConnectorBotTeamsCompany[],
  asked: number
): ConnectorBotTeamsCompany[] =>
  seen.filter(({ companyId }) => (disconnectedAt.get(`${botId}:${companyId}`) ?? 0) <= asked)

type TeamsRecordChange =
  /** `asked`: teamsDisconnects when the state was asked for. */
  { seen: readonly ConnectorBotTeamsCompany[]; asked: number; domain?: string } | { remove: string }

// A company the answer leaves out stays, with its people: only Disconnect takes one off.
// `domain`: of the one company a sign-in saw.
function withSeen(bot: Bot, seen: readonly ConnectorBotTeamsCompany[], domain?: string) {
  const next = new Map(botTeamsCompanies(bot).map((link) => [link.companyId, link]))
  let changed = false
  for (const { companyId, state, since } of seen) {
    const saved = next.get(companyId)
    const link: BotTeamsLink = { ...saved, companyId, state, since }
    // Already saved, or an older answer landing late.
    const stale = saved
      ? since < saved.since || (since === saved.since && state === saved.state)
      : next.size >= BOT_MAX_CONNECTOR_WORKSPACES
    const kept = stale ? saved : link
    const named = kept && domain !== undefined ? { ...kept, domain } : kept
    if (named && (!stale || named.domain !== saved?.domain)) {
      next.set(companyId, named)
      changed = true
    }
  }
  return changed ? { teamsCompanies: [...next.values()] } : null
}

/** False when it could not be saved, or the account changed since it was asked for. */
export async function recordTeams(
  runtime: { parts: { bots: Pick<RuntimeBotsPart, 'records'> } },
  botId: string,
  change: TeamsRecordChange,
  accountChanged: () => boolean
): Promise<boolean> {
  let current = true
  try {
    const save = () =>
      runtime.parts.bots.records.update(botId, (bot) => {
        if (accountChanged()) {
          current = false
          return null
        }
        if ('seen' in change) {
          return withSeen(bot, stillConnected(botId, change.seen, change.asked), change.domain)
        }
        disconnectedAt.set(`${botId}:${change.remove}`, ++disconnects)
        // Written even with no such row (an older Orca drops them): its people go with this write.
        return {
          teamsCompanies: botTeamsCompanies(bot).filter((link) => link.companyId !== change.remove)
        }
      })
    // Whoever reads a state now is not who brought it about.
    await ('seen' in change ? outsideActiveRpcCall(save) : save())
    return current
  } catch (cause) {
    console.error('Failed to save an agent’s Teams state:', cause)
    return false
  }
}

/** `seen` as it was saved: without a company there was no room for, or an older state landing late. */
export function savedOf(
  runtime: { parts: { bots: Pick<RuntimeBotsPart, 'records'> } },
  botId: string,
  seen: readonly ConnectorBotTeamsCompany[]
): ConnectorBotTeamsCompany[] {
  const links =
    runtime.parts.bots.records.list().find((bot) => bot.id === botId)?.teamsCompanies ?? []
  return seen.flatMap((company) => {
    const { companyId, state, since, needsOwner } = company
    const link = links.find((entry) => entry.companyId === companyId)
    const same = link?.state === state && link.since === since
    return !link
      ? []
      : same
        ? company
        : { companyId, state: link.state, since: link.since, needsOwner }
  })
}
