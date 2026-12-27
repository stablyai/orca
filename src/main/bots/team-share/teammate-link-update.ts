// The shared agent's links a teammate may change through `bots.update`: off a Linear workspace, GitHub org
// or Discord server, and back in an org it was taken off. Adding a link signs in as the owner, so it stays his.
import { botDiscordServers, botLinearWorkspaces, type Bot } from '#shared/bot-types'
import type { BotHostUpdates, BotUpdateParams } from '#shared/rpc-contract/bots-params'
import { InvalidArgumentError } from '../../runtime/rpc/core'

const FIELDS = ['linearWorkspaces', 'github', 'discordServers'] as const
type LinkUpdate = Pick<BotUpdateParams['updates'], (typeof FIELDS)[number]>

export const LINKS_ARE_THE_OWNERS =
  'Only the owner can change connector bindings through bots.update.'

export const changesTeammateLinks = (updates: LinkUpdate): boolean =>
  FIELDS.some((field) => updates[field] !== undefined)

/** The saved links still named; naming one that isn't saved would add it. */
function keptLinks<T>(saved: readonly T[], sent: readonly T[], idOf: (link: T) => string): T[] {
  const named = new Set(sent.map(idOf))
  const kept = saved.filter((link) => named.has(idOf(link)))
  if (kept.length !== named.size) {
    throw new InvalidArgumentError(LINKS_ARE_THE_OWNERS)
  }
  return kept
}

/** What to save for a teammate's change: only ids are read from it, the links come from the record. */
export function teammateLinkUpdate(current: Bot, updates: LinkUpdate): BotHostUpdates {
  const { linearWorkspaces, github, discordServers } = updates
  if (Object.keys(updates).length !== 1 || (github && !current.github)) {
    throw new InvalidArgumentError(LINKS_ARE_THE_OWNERS)
  }
  if (linearWorkspaces) {
    const saved = botLinearWorkspaces(current)
    return { linearWorkspaces: keptLinks(saved, linearWorkspaces, (link) => link.workspaceId) }
  }
  if (discordServers) {
    const saved = botDiscordServers(current)
    return { discordServers: keptLinks(saved, discordServers, (link) => link.guildId) }
  }
  return {
    github: github && {
      ...current.github,
      removedInstallationIds: github.removedInstallationIds ?? []
    }
  }
}
