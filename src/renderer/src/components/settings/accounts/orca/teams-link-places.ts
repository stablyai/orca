import { botTeamsCompanies, type Bot } from '#shared/bot-types'
import type { ConnectorLink } from '#shared/connectors/connector-links-contract'

const short = (id: string): string => id.slice(0, 8)

/** The links with a place for each of Teams', whose names the cloud doesn't keep: the company as this
 *  computer's bots know it, else a part of its id where there are several to tell apart. */
export function withTeamsPlaces(
  links: readonly ConnectorLink[],
  bots: readonly Bot[]
): readonly ConnectorLink[] {
  const teams = links.filter(({ source }) => source === 'teams')
  const companies = bots.flatMap(botTeamsCompanies)
  const domainOf = ({ workspaceId }: ConnectorLink) =>
    companies.find(({ companyId, domain }) => companyId === workspaceId && domain)?.domain
  const only = teams.length === 1
  const base = (link: ConnectorLink) => domainOf(link) ?? (only ? '' : short(link.workspaceId))
  const ways = [
    base,
    (link: ConnectorLink) => `${base(link)} (${short(link.workspaceId)}, ${short(link.userId)})`
  ]
  const place = ways.find((way) => new Set(teams.map(way)).size === teams.length) ?? ways[1]!
  return links.map((link) =>
    link.source === 'teams' && !link.workspaceName ? { ...link, workspaceName: place(link) } : link
  )
}
