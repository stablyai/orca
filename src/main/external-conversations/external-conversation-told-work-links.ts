import type { ConnectorWorkLink } from '#shared/connectors/connector-work-link-contract'
import type { ExternalConversationLink } from '#shared/connectors/external-conversation-link'

/** A bot's Linear thread shows its work's pull requests beside it; each is told once. Other
 *  sources show none, so their turn ends never wait on the lookup. */
export class ToldWorkLinks {
  // The pull request links each chat's conversation was told of.
  private told = new Map<string, Set<string>>()

  constructor(
    private readonly read: (link: ExternalConversationLink) => Promise<ConnectorWorkLink[]>
  ) {}

  async next(paneKey: string, link: ExternalConversationLink): Promise<ConnectorWorkLink[]> {
    if (!link.bot || link.source !== 'linear') {
      return []
    }
    // Capture the current watch before awaiting so a late result cannot repopulate a new one.
    const history = this.told
    const available = await this.read(link).catch(() => [])
    if (available.length === 0) {
      return []
    }
    const told = history.get(paneKey) ?? new Set<string>()
    history.set(paneKey, told)
    const links = available.filter(({ url }) => !told.has(url))
    links.forEach(({ url }) => told.add(url))
    return links
  }

  clear(): void {
    this.told = new Map()
  }
}
