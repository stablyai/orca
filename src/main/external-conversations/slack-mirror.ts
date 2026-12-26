// Posts the owner's Orca-typed messages into their bot chat's Slack thread, and holds the turn's
// reply until those posts settled, so Slack never shows an answer before its question.
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import type { SlackMirrorStatus } from '../../shared/connectors/connector-slack-mirror-contract'
import { slackMirrorDefault } from '../../shared/connectors/slack-mirror-default'
import {
  conversationOpener,
  slackMirrorAvailable,
  slackMirrorMayPost,
  slackMirrorPosts
} from '../../shared/connectors/slack-mirror-state'
import {
  cloudConversation,
  type ConnectorAsker
} from '../../shared/connectors/connector-cloud-contract'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import type { AdmittedMessage } from '../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import {
  clientMessageIdOf,
  nullIfThrown,
  resolveDirectMirrorTransport,
  sendMirrorPost,
  type ConversationMirrorTransport
} from './conversation-mirror-transport'
import { readLinks, type LinkedConversation } from './external-conversation-links'
import {
  mirrorLinkTarget,
  SlackMirrorLinks,
  type MirrorLinkTarget,
  type SlackMirrorLinkDeps,
  type SlackMirrorTurn
} from './slack-mirror-links'
export type { SlackMirrorTurn }
import {
  cacheSlackMirrorStatus,
  deleteSlackMirrorMessage,
  mirroringCloud,
  readSlackMirrorStatus,
  type SlackMirrorCall,
  type SlackMirrorCloud
} from './slack-mirror-cloud'

export type SlackMirrorDeps = SlackMirrorLinkDeps & {
  cloud: () => SlackMirrorCloud | null
  /** Direct local connector mirror transport for links matched by `accepts`. */
  transport?: () => ConversationMirrorTransport | null
  /** The Orca account's name, posted beside the words. */
  orcaName: () => string
  /** A bot's "Post my Orca messages to Slack threads I start"; undefined reads as on. */
  botSetting: (botId: string) => boolean | undefined
  /** A message of the chat, read back for Retry. */
  readMessage: (sessionId: string, itemId: string) => Promise<AgentJournalMessageItem | null>
  signal: AbortSignal
  random?: () => number
}

const STATUS_TTL_MS = 5 * 60_000

function isPersonsMessage(body: AgentJournalMessageItem): boolean {
  return body.role === 'user' && !body.from && !body.origin && !body.command
}

type MirrorPostAttempt = {
  sessionId: string
  target: MirrorLinkTarget
  itemId: string
  clientMessageId: string
  body: AgentJournalMessageItem
  explicit?: boolean
}

export class SlackMirror extends SlackMirrorLinks {
  private readonly statusCache = new Map<string, { at: number; status: SlackMirrorStatus }>()

  constructor(protected override readonly deps: SlackMirrorDeps) {
    super(deps)
  }

  private enabled(): SlackMirrorCloud | null {
    return mirroringCloud(this.deps.cloud())
  }

  private directTransport(link: ExternalConversationLink): ConversationMirrorTransport | null {
    return resolveDirectMirrorTransport(link, this.deps.accepts, this.deps.transport)
  }

  private caller(cloud: SlackMirrorCloud, botId: string): SlackMirrorCall {
    return { cloud, botId, signal: this.deps.signal, random: this.deps.random ?? Math.random }
  }

  /** A thread's new chat records who began it, which sets whether it posts back. A link rebound to
   *  another chat (`fresh` false) keeps what it had: a chat from before this stays off. */
  opened(
    linked: LinkedConversation | null,
    asker: ConnectorAsker,
    fresh: boolean
  ): LinkedConversation | null {
    if (!linked || !fresh) {
      return linked
    }
    const { link, workspace } = linked
    if (link.opener || !link.bot || !this.accepts(link)) {
      return linked
    }
    const opener = conversationOpener(asker)
    const direct = this.directTransport(link)
    const mirror = direct
      ? direct.defaultOn(link, asker)
      : link.source === 'slack'
        ? slackMirrorDefault(opener, asker.place.kind, link, this.deps.botSetting(link.bot.botId))
        : false
    const next = { ...link, opener, mirror }
    return this.write(linked, next) ? { workspace, link: next } : linked
  }

  /** A message a chat admitted: the owner's own, in a chat that posts to its thread, posts there.
   *  Deliveries, mail and automation runs carry `origin` or `from`, so they never do; a delivery
   *  from the thread proves it open again. */
  admitted(message: AdmittedMessage): void {
    const workspace = { worktreeId: message.workspaceId, sshHostId: null }
    const link = readLinks(this.deps.store, workspace).find(
      (entry) => entry.sessionId === message.sessionId
    )
    if (!link || !this.accepts(link)) {
      return
    }
    const linked = { workspace, link }
    if (message.body.origin === 'connector' && link.mirrorBlocked) {
      const { mirrorBlocked: _cleared, ...open } = link
      this.write(linked, open)
      return
    }
    const direct = this.directTransport(link)
    if (
      !isPersonsMessage(message.body) ||
      !slackMirrorMayPost(link) ||
      (!direct && !this.enabled())
    ) {
      return
    }
    const itemId = agentJournalSubmissionKey(message.clientMessageId)
    const target = mirrorLinkTarget(link)
    this.trackTurnPost(message.sessionId, target, itemId)
    // Recorded now, so a turn that ends before the post answers waits for it.
    this.record(linked, itemId, { state: 'posting', at: Date.now() })
    void this.postOnce({
      sessionId: message.sessionId,
      target,
      itemId,
      clientMessageId: message.clientMessageId,
      body: message.body
    })
  }

  /** Posts a failed message again; its turn's held reply follows once it posts. */
  async retry(sessionId: string, itemId: string): Promise<boolean> {
    const linked = this.linkOfSession(sessionId)
    const clientMessageId = clientMessageIdOf(itemId)
    if (linked?.link.mirrorPosts?.[itemId]?.state !== 'failed' || !clientMessageId) {
      return false
    }
    const target = mirrorLinkTarget(linked.link)
    const direct = this.directTransport(linked.link)
    if ((!direct && !this.enabled()) || !slackMirrorMayPost({ ...linked.link, mirror: true })) {
      return false
    }
    const body = await this.deps.readMessage(sessionId, itemId)
    // Read again after the wait: the link may have changed or been replaced meanwhile, and is written whole.
    const current = this.linkOfTarget(sessionId, target)
    if (!body || !current || current.link.mirrorPosts?.[itemId]?.state !== 'failed') {
      return false
    }
    this.record(current, itemId, { state: 'posting', at: Date.now() })
    await this.postOnce({ sessionId, target, itemId, clientMessageId, body, explicit: true })
    return true
  }

  /** Deletes a posted message from the thread; its badge goes. */
  async deleteFromSlack(sessionId: string, itemId: string): Promise<boolean> {
    const linked = this.linkOfSession(sessionId)
    const clientMessageId = clientMessageIdOf(itemId)
    const cloud = this.enabled()
    const conversation = linked && cloudConversation(linked.link)
    if (
      !linked?.link.bot ||
      linked.link.mirrorPosts?.[itemId]?.state !== 'posted' ||
      !clientMessageId ||
      !cloud ||
      !conversation
    ) {
      return false
    }
    const target = mirrorLinkTarget(linked.link)
    if (
      !(await deleteSlackMirrorMessage(
        this.caller(cloud, linked.link.bot.botId),
        clientMessageId,
        conversation
      ))
    ) {
      return false
    }
    const current = this.linkOfTarget(sessionId, target)
    if (current) {
      this.record(current, itemId, null)
    }
    return true
  }

  /** What the cloud says of the chat's thread, cached a few minutes per chat. It keeps what the
   *  thread can take on the link: blocked or clear again, and whether it is Slack Connect. */
  async status(sessionId: string, target?: MirrorLinkTarget): Promise<SlackMirrorStatus | null> {
    const linked = target ? this.linkOfTarget(sessionId, target) : this.linkOfSession(sessionId)
    const direct = linked?.link.bot ? this.directTransport(linked.link) : null
    if (direct && linked) {
      return direct.status(linked.link)
    }
    const cloud = this.enabled()
    if (!linked?.link.bot || !cloud || !slackMirrorAvailable(linked.link)) {
      return null
    }
    const expected = mirrorLinkTarget(linked.link)
    const key = `${linked.link.bot.botId}\u0000${linked.link.externalId}`
    const cached = this.statusCache.get(key)
    if (cached && Date.now() - cached.at < STATUS_TTL_MS) {
      return cached.status
    }
    const read = await readSlackMirrorStatus(
      this.caller(cloud, linked.link.bot.botId),
      linked.link.externalId
    )
    const current = this.linkOfTarget(sessionId, expected)
    if (!read || !current) {
      return read
    }
    cacheSlackMirrorStatus(this.statusCache, key, read, STATUS_TTL_MS)
    this.keepStatus(current, read)
    return read
  }

  /** A default-on chat reads its thread before posting: a Slack Connect thread the owner never
   *  turned on stays in Orca, and an unread one fails with Retry rather than post. */
  private async postOnce(attempt: MirrorPostAttempt): Promise<void> {
    const { sessionId, target, itemId } = attempt
    const linked = this.linkOfTarget(sessionId, target)
    if (!linked) {
      return
    }
    if (!linked.link.mirrorChosen && linked.link.mirrorExternal === undefined) {
      await nullIfThrown(() => this.status(sessionId, target))
    }
    const current = this.linkOfTarget(sessionId, target)
    if (!current || current.link.mirrorPosts?.[itemId]?.state !== 'posting') {
      return
    }
    const effective = attempt.explicit ? { ...current.link, mirror: true } : current.link
    if (slackMirrorPosts(effective)) {
      await this.post(attempt)
    } else if (slackMirrorMayPost(effective)) {
      this.failed(current, itemId, 'status_unknown')
    } else {
      this.settled(current, itemId, null)
    }
  }

  private async post(attempt: MirrorPostAttempt): Promise<void> {
    const { sessionId, target, itemId, clientMessageId, body } = attempt
    const linked = this.linkOfTarget(sessionId, target)
    const direct = linked ? this.directTransport(linked.link) : null
    const sent = linked
      ? await nullIfThrown(() =>
          sendMirrorPost({
            link: linked.link,
            direct,
            cloud: direct ? null : this.enabled(),
            caller: (cloud, botId) => this.caller(cloud, botId),
            clientMessageId,
            body,
            orcaName: this.deps.orcaName(),
            signal: this.deps.signal
          })
        )
      : null
    const current = this.linkOfTarget(sessionId, target)
    if (!current) {
      return
    }
    if (sent?.ok) {
      const { mirrorBlocked: _cleared, ...open } = current.link
      this.settled({ ...current, link: open }, itemId, { state: 'posted', at: Date.now() })
      return
    }
    this.failed(
      current,
      itemId,
      sent?.error ?? (sent?.status === null || !sent ? 'cloud_unreachable' : 'transient')
    )
  }
}
