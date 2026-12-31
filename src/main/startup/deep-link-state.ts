import {
  formatBotAccessRequestDeepLink,
  formatBotDeepLink,
  formatAccountLinkDeepLink,
  parseBotAccessRequestDeepLink,
  parseBotDeepLink,
  parseAccountLinkDeepLink,
  type BotAccessRequestDeepLink,
  type BotDeepLink,
  type BotDeepLinkOutcome,
  type ConnectorLinkDeepLink,
  type ConnectorLinkSource,
  type AccountLinkDeepLink
} from '../../shared/bot-deep-link'
import {
  botShareIdFromArguments,
  skillShareIdFromArguments
} from '../../shared/skills/sharing/skill-share-link'
import {
  formatBotGroupPostLink,
  parseBotGroupPostLink,
  type BotGroupPostLink
} from '#shared/bots/groups/bot-group-post-link'
import { formatConnectorLinkDeepLink, parseConnectorLinkDeepLink } from './connector-link-deep-link'
import { PendingDeepLinkState } from './open-routing/skill-share-deep-link-state'

export type DeepLink =
  | { kind: 'skill-share'; shareId: string }
  | { kind: 'bot-share'; shareId: string }
  | { kind: 'bot'; link: BotDeepLink }
  | { kind: 'group-post'; link: BotGroupPostLink }
  | { kind: 'connector-link'; link: ConnectorLinkDeepLink }
  | { kind: 'access-request'; link: BotAccessRequestDeepLink }
  | { kind: 'account-link'; link: AccountLinkDeepLink }

function deepLinkOf(value: string): DeepLink | null {
  const accessRequest = parseBotAccessRequestDeepLink(value)
  if (accessRequest) {
    return { kind: 'access-request', link: accessRequest }
  }
  const bot = parseBotDeepLink(value)
  if (bot) {
    return { kind: 'bot', link: bot }
  }
  const groupPost = parseBotGroupPostLink(value)
  if (groupPost) {
    return { kind: 'group-post', link: groupPost }
  }
  const connector = parseConnectorLinkDeepLink(value)
  if (connector) {
    return { kind: 'connector-link', link: connector }
  }
  const accountLink = parseAccountLinkDeepLink(value)
  if (accountLink) {
    return { kind: 'account-link', link: accountLink }
  }
  const botShareId = botShareIdFromArguments([value])
  if (botShareId) {
    return { kind: 'bot-share', shareId: botShareId }
  }
  const shareId = skillShareIdFromArguments([value])
  return shareId ? { kind: 'skill-share', shareId } : null
}

/** Holds the latest link of each kind until the renderer pulls it. */
export class DeepLinkState {
  // Skill and bot shares keep the shared repeat-click and burst guard.
  private readonly skillShares: PendingDeepLinkState
  private readonly botShares: PendingDeepLinkState
  private pendingBotLink: { link: BotDeepLink; resolving: boolean } | null = null
  private pendingGroupPost: BotGroupPostLink | null = null
  // The latest link of each service, so a GitHub link never replaces a Linear one.
  private readonly pendingConnectorLinks = new Map<ConnectorLinkSource, ConnectorLinkDeepLink>()
  private pendingAccessRequest: BotAccessRequestDeepLink | null = null
  private pendingAccountLink: AccountLinkDeepLink | null = null

  constructor(now?: () => number) {
    this.skillShares = new PendingDeepLinkState(([shareId]) => shareId ?? null, now)
    this.botShares = new PendingDeepLinkState(([shareId]) => shareId ?? null, now)
  }

  /** Whether macOS `open-url` should claim this URL. */
  accepts(url: string): boolean {
    return deepLinkOf(url) !== null
  }

  /** True when argv held a link; a handoff can carry one of each kind. */
  capture(argv: readonly string[], publish?: (link: DeepLink) => void): boolean {
    const links = argv.flatMap((value) => deepLinkOf(value) ?? [])
    for (const link of links) {
      if (link.kind === 'skill-share') {
        this.skillShares.capture([link.shareId], () => publish?.(link))
        continue
      }
      if (link.kind === 'bot-share') {
        this.botShares.capture([link.shareId], () => publish?.(link))
        continue
      }
      if (link.kind === 'bot') {
        this.pendingBotLink = { link: link.link, resolving: false }
      } else if (link.kind === 'group-post') {
        this.pendingGroupPost = link.link
      } else if (link.kind === 'access-request') {
        this.pendingAccessRequest = link.link
      } else if (link.kind === 'account-link') {
        this.pendingAccountLink = link.link
      } else {
        this.pendingConnectorLinks.set(link.link.source, link.link)
      }
      publish?.(link)
    }
    return links.length > 0
  }

  consumeSkillShare(): string | null {
    return this.skillShares.consume()
  }

  consumeBotShare(): string | null {
    return this.botShares.consume()
  }

  hasPendingBotLink(): boolean {
    return this.pendingBotLink?.resolving === false
  }

  // Keep the link through a lost read, without consuming a newer click on return.
  async resolveBotLink(
    resolve: (link: BotDeepLink) => Promise<BotDeepLinkOutcome>
  ): Promise<BotDeepLinkOutcome | null> {
    const pending = this.pendingBotLink
    if (!pending || pending.resolving) {
      return null
    }
    pending.resolving = true
    try {
      const outcome = await resolve(pending.link)
      if (this.pendingBotLink !== pending) {
        return null
      }
      this.pendingBotLink = null
      return outcome
    } finally {
      pending.resolving = false
    }
  }

  consumeBotLink(): BotDeepLink | null {
    const pending = this.pendingBotLink
    this.pendingBotLink = null
    return pending?.link ?? null
  }

  consumeGroupPost(): BotGroupPostLink | null {
    const link = this.pendingGroupPost
    this.pendingGroupPost = null
    return link
  }

  /** One pending service link, or null; pull again for another. */
  consumeConnectorLink(): ConnectorLinkDeepLink | null {
    const [link] = this.pendingConnectorLinks.values()
    if (!link) {
      return null
    }
    this.pendingConnectorLinks.delete(link.source)
    return link
  }

  consumeAccessRequest(): BotAccessRequestDeepLink | null {
    const link = this.pendingAccessRequest
    this.pendingAccessRequest = null
    return link
  }

  consumeAccountLink(): AccountLinkDeepLink | null {
    const link = this.pendingAccountLink
    this.pendingAccountLink = null
    return link
  }

  /** Bots off: links that act on the account's bots are dropped. */
  discardConnectorLinks(): void {
    this.pendingConnectorLinks.clear()
    this.pendingAccessRequest = null
    this.pendingAccountLink = null
    this.botShares.consume()
  }

  /** Pending links as launch arguments for another instance. */
  drainArguments(): string[] {
    const shareId = this.consumeSkillShare()
    const bot = this.consumeBotLink()
    const groupPost = this.consumeGroupPost()
    const connectorLinks = [...this.pendingConnectorLinks.values()]
    this.pendingConnectorLinks.clear()
    const accessRequest = this.consumeAccessRequest()
    const accountLink = this.consumeAccountLink()
    const botShareId = this.consumeBotShare()
    return [
      ...(shareId ? [`orca://skills/share/${shareId}`] : []),
      ...(bot ? [formatBotDeepLink(bot)] : []),
      ...(groupPost ? [formatBotGroupPostLink(groupPost)] : []),
      ...connectorLinks.map(formatConnectorLinkDeepLink),
      ...(accessRequest ? [formatBotAccessRequestDeepLink(accessRequest)] : []),
      ...(accountLink ? [formatAccountLinkDeepLink(accountLink)] : []),
      ...(botShareId ? [`orca://bots/share/${botShareId}`] : [])
    ]
  }
}
