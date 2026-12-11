import {
  formatBotAccessRequestDeepLink,
  formatBotDeepLink,
  parseBotAccessRequestDeepLink,
  parseBotDeepLink,
  type BotAccessRequestDeepLink,
  type BotDeepLink,
  type ConnectorLinkDeepLink,
  type ConnectorLinkSource
} from '../../shared/bot-deep-link'
import {
  botShareIdFromArguments,
  skillShareIdFromArguments
} from '../../shared/skills/sharing/skill-share-link'
import { formatConnectorLinkDeepLink, parseConnectorLinkDeepLink } from './connector-link-deep-link'
import { PendingDeepLinkState } from './open-routing/skill-share-deep-link-state'
import {
  cloudBotRunLinkToken,
  formatCloudBotRunLink
} from '../../shared/cloud-bots-ipc/cloud-bots-run-link'
import {
  formatCloudBotRunOpenLink,
  parseCloudBotRunOpenLink,
  type CloudBotRunOpenLink
} from '../../shared/cloud-bots-gateway/cloud-bots-run-open-link'
import {
  isSlackConnectDeepLink,
  SLACK_CONNECT_DEEP_LINK
} from '../../shared/connectors/slack-connect-deep-link'

export type DeepLink =
  | { kind: 'skill-share'; shareId: string }
  | { kind: 'bot-share'; shareId: string }
  | { kind: 'bot'; link: BotDeepLink }
  | { kind: 'connector-link'; link: ConnectorLinkDeepLink }
  | { kind: 'access-request'; link: BotAccessRequestDeepLink }
  | { kind: 'cloud-bot-link'; token: string }
  | { kind: 'cloud-bot-run'; link: CloudBotRunOpenLink }
  | { kind: 'slack-connect' }

function deepLinkOf(value: string): DeepLink | null {
  if (isSlackConnectDeepLink(value)) {
    return { kind: 'slack-connect' }
  }
  const cloudBotToken = cloudBotRunLinkToken(value)
  if (cloudBotToken) {
    return { kind: 'cloud-bot-link', token: cloudBotToken }
  }
  const cloudBotRun = parseCloudBotRunOpenLink(value)
  if (cloudBotRun) {
    return { kind: 'cloud-bot-run', link: cloudBotRun }
  }
  const accessRequest = parseBotAccessRequestDeepLink(value)
  if (accessRequest) {
    return { kind: 'access-request', link: accessRequest }
  }
  const bot = parseBotDeepLink(value)
  if (bot) {
    return { kind: 'bot', link: bot }
  }
  const connector = parseConnectorLinkDeepLink(value)
  if (connector) {
    return { kind: 'connector-link', link: connector }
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
  private pendingBotLink: BotDeepLink | null = null
  // The latest link of each service, so a GitHub link never replaces a Linear one.
  private readonly pendingConnectorLinks = new Map<ConnectorLinkSource, ConnectorLinkDeepLink>()
  private pendingAccessRequest: BotAccessRequestDeepLink | null = null
  private pendingCloudBotLink: string | null = null
  private pendingCloudBotRun: CloudBotRunOpenLink | null = null
  private pendingSlackConnect = false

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
      if (link.kind === 'cloud-bot-link') {
        this.pendingCloudBotLink = link.token
      } else if (link.kind === 'cloud-bot-run') {
        this.pendingCloudBotRun = link.link
      } else if (link.kind === 'slack-connect') {
        this.pendingSlackConnect = true
      } else if (link.kind === 'bot') {
        this.pendingBotLink = link.link
      } else if (link.kind === 'access-request') {
        this.pendingAccessRequest = link.link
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

  consumeBotLink(): BotDeepLink | null {
    const link = this.pendingBotLink
    this.pendingBotLink = null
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

  /** A cloud bot run link from a Slack post; it resolves signed in, in the renderer. */
  consumeCloudBotLink(): string | null {
    const token = this.pendingCloudBotLink
    this.pendingCloudBotLink = null
    return token
  }

  /** A cloud bot run from `orca cloud bots open`; it resolves signed in, in the renderer. */
  consumeCloudBotRun(): CloudBotRunOpenLink | null {
    const link = this.pendingCloudBotRun
    this.pendingCloudBotRun = null
    return link
  }

  /** "Link your Slack account" from a cloud bot's Slack reply; the renderer starts the trip. */
  consumeSlackConnect(): boolean {
    const pending = this.pendingSlackConnect
    this.pendingSlackConnect = false
    return pending
  }

  consumeAccessRequest(): BotAccessRequestDeepLink | null {
    const link = this.pendingAccessRequest
    this.pendingAccessRequest = null
    return link
  }

  /** Bots off: links that act on the account's bots are dropped. */
  discardConnectorLinks(): void {
    this.pendingConnectorLinks.clear()
    this.pendingAccessRequest = null
    this.botShares.consume()
  }

  /** Pending links as launch arguments for another instance. */
  drainArguments(): string[] {
    const shareId = this.consumeSkillShare()
    const bot = this.consumeBotLink()
    const connectorLinks = [...this.pendingConnectorLinks.values()]
    this.pendingConnectorLinks.clear()
    const accessRequest = this.consumeAccessRequest()
    const botShareId = this.consumeBotShare()
    const cloudBotLink = this.consumeCloudBotLink()
    const cloudBotRun = this.consumeCloudBotRun()
    const slackConnect = this.consumeSlackConnect()
    return [
      ...(shareId ? [`orca://skills/share/${shareId}`] : []),
      ...(bot ? [formatBotDeepLink(bot)] : []),
      ...connectorLinks.map(formatConnectorLinkDeepLink),
      ...(accessRequest ? [formatBotAccessRequestDeepLink(accessRequest)] : []),
      ...(botShareId ? [`orca://bots/share/${botShareId}`] : []),
      ...(cloudBotLink ? [formatCloudBotRunLink(cloudBotLink)] : []),
      ...(cloudBotRun ? [formatCloudBotRunOpenLink(cloudBotRun)] : []),
      ...(slackConnect ? [SLACK_CONNECT_DEEP_LINK] : [])
    ]
  }
}
