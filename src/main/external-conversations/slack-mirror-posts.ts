// A message's one post to its chat's Slack thread: posting it, and keeping it once the message is
// handed over again as a later send.
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type {
  SlackMirrorDeleteBody,
  SlackMirrorUpdateBody
} from '../../shared/connectors/connector-slack-mirror-contract'
import type { SlackMirrorPost } from '../../shared/connectors/external-conversation-link'
import { slackMirrorMayPost, slackMirrorPosts } from '../../shared/connectors/slack-mirror-state'
import { cloudConversation } from '../../shared/connectors/connector-cloud-contract'
import type { ConnectorResult } from '../connector-cloud/connector-cloud-request'
import { slackMirrorStatusReader } from './slack-mirror-status'
import { SlackMirrorLinks, type SlackMirrorLinkDeps } from './slack-mirror-links'
import {
  mirroringCloud,
  postSlackMirrorMessage,
  slackMirrorCall,
  slackMirrorContent,
  type SlackMirrorCall,
  type SlackMirrorCloud
} from './slack-mirror-cloud'
import {
  clientMessageIdOf,
  movedSlackMirrorPost,
  settledSlackMirrorPost,
  slackMirrorChange,
  slackMirrorCloudId,
  slackMirrorPostKey,
  slackMirrorPostOf
} from './slack-mirror-handover'

export type SlackMirrorDeps = SlackMirrorLinkDeps & {
  cloud: () => SlackMirrorCloud | null
  /** The Orca account's name, posted beside the words. */
  orcaName: () => string
  /** A bot's "Post my Orca messages to Slack threads I start"; undefined reads as on. */
  botSetting: (botId: string) => boolean | undefined
  /** A message of the chat, read back for Retry and for a hand-over's edits. */
  readMessage: (
    sessionId: string,
    clientMessageId: string
  ) => Promise<AgentJournalMessageItem | null>
  signal: AbortSignal
  random?: () => number
}

const UNREADABLE: ConnectorResult<unknown> = {
  ok: false,
  status: null,
  error: 'transient',
  retryAfterMs: null
}

/** Slack no longer has the post, which is what a delete wanted. */
export function slackMirrorGone(answer: ConnectorResult<unknown>): boolean {
  return answer.ok || answer.error === 'not_found' || answer.error === 'deleted'
}

export class SlackMirrorPosts extends SlackMirrorLinks {
  constructor(protected override readonly deps: SlackMirrorDeps) {
    super(deps)
  }

  protected enabled(): SlackMirrorCloud | null {
    return mirroringCloud(this.deps.cloud())
  }

  protected caller(cloud: SlackMirrorCloud, botId: string): SlackMirrorCall {
    return { cloud, botId, signal: this.deps.signal, random: this.deps.random ?? Math.random }
  }

  readonly status = slackMirrorStatusReader({
    linked: (sessionId) => this.linkOfSession(sessionId),
    call: (botId) => {
      const cloud = this.enabled()
      return cloud ? this.caller(cloud, botId) : null
    },
    keep: (link, status) => this.keepStatus(link, status)
  })

  /** A default-on chat reads its thread before posting: a Slack Connect thread the owner never
   *  turned on stays in Orca, and an unread one fails with Retry rather than post (Q3). */
  protected async postOnce(
    sessionId: string,
    itemId: string,
    clientMessageId: string,
    body: AgentJournalMessageItem
  ): Promise<void> {
    const linked = this.linkOfSession(sessionId)
    if (linked && !linked.link.mirrorChosen && linked.link.mirrorExternal === undefined) {
      await this.status(sessionId)
    }
    const current = this.linkOfSession(sessionId)
    const key = current && slackMirrorPostKey(current.link, itemId, clientMessageId)
    if (current && key && slackMirrorPosts(current.link)) {
      await this.post(sessionId, itemId, clientMessageId, body)
    } else if (current && key && slackMirrorMayPost(current.link)) {
      this.failed(current, key, 'status_unknown')
    } else if (current && key) {
      this.settled(current, key, null)
    }
  }

  /** Posts under `clientMessageId`. A post a hand-over moved meanwhile settles where it is now, once
   *  it also shows what the message says now. */
  protected async post(
    sessionId: string,
    itemId: string,
    clientMessageId: string,
    body: AgentJournalMessageItem
  ): Promise<void> {
    const linked = this.linkOfSession(sessionId)
    const cloud = this.enabled()
    const conversation = linked && cloudConversation(linked.link)
    const sent =
      linked?.link.bot && conversation && cloud
        ? await postSlackMirrorMessage(this.caller(cloud, linked.link.bot.botId), {
            clientMessageId,
            conversation,
            body,
            orcaName: this.deps.orcaName()
          })
        : null
    const current = this.linkOfSession(sessionId)
    if (!current) {
      return
    }
    const key = slackMirrorPostKey(current.link, itemId, clientMessageId)
    if (!key) {
      // Dismissed or deleted meanwhile: it stays gone, and nothing waits on it.
      this.settled(current, itemId, null)
      return
    }
    if (sent?.ok) {
      const { mirrorBlocked: _cleared, ...open } = current.link
      if (key !== itemId) {
        this.write(current, open)
        await this.converge(sessionId, key, true)
        return
      }
      const post = settledSlackMirrorPost(open.mirrorPosts?.[key], { state: 'posted' })
      this.settled({ ...current, link: open }, key, post)
      return
    }
    this.failed(
      current,
      key,
      sent?.error ?? (sent?.status === null || !sent ? 'cloud_unreachable' : 'transient')
    )
  }

  /** A message handed over again as `itemId`: its one post moves there, keeping the send it went
   *  under, and then shows what the message says now. Returns where the post was; null when it has
   *  none (never posted, dismissed or deleted), so it never posts a second time. */
  protected handedOver(sessionId: string, firstAdmittedAs: string, itemId: string): string | null {
    const linked = this.linkOfSession(sessionId)
    const found = linked && slackMirrorPostOf(linked.link, firstAdmittedAs)
    const cloudId = found && slackMirrorCloudId(found.itemId, found.post)
    if (!linked || !found || !cloudId) {
      return null
    }
    if (found.itemId === itemId) {
      return itemId
    }
    const posted = found.post.state === 'posted'
    const moved: SlackMirrorPost = {
      ...found.post,
      clientMessageId: cloudId,
      firstAdmittedAs,
      ...(posted && !found.post.deletePending ? { state: 'posting', at: Date.now() } : {})
    }
    if (!this.write(linked, movedSlackMirrorPost(linked.link, found.itemId, itemId, moved))) {
      return null
    }
    // A post still going converges once it answers; a failed one waits for Retry.
    if (posted && !found.post.deletePending) {
      void this.converge(sessionId, itemId, true)
    }
    return found.itemId
  }

  /** Brings the post under the record's earlier send to what `itemId` says now: no call when
   *  nothing changed, an edit in place for text, and otherwise a delete and a fresh post under the
   *  item's own send. `posted`: Slack already took the earlier send. */
  protected async converge(sessionId: string, itemId: string, posted: boolean): Promise<void> {
    const linked = this.linkOfSession(sessionId)
    const record = linked?.link.mirrorPosts?.[itemId]
    const cloudId = record?.clientMessageId
    const cloud = this.enabled()
    const conversation = linked && cloudConversation(linked.link)
    if (record?.deletePending) {
      return
    }
    const visibleSendId = clientMessageIdOf(itemId)
    if (!linked?.link.bot || !record || !cloudId || !cloud || !conversation || !visibleSendId) {
      if (linked && record) {
        this.failed(linked, itemId, 'cloud_unreachable')
      }
      return
    }
    const call = this.caller(cloud, linked.link.bot.botId)
    if (record.replacePending) {
      return this.replace(sessionId, itemId, { v: 1, clientMessageId: cloudId, conversation }, call)
    }
    const [sent, current] = await Promise.all([
      this.deps.readMessage(sessionId, cloudId),
      this.deps.readMessage(sessionId, visibleSendId)
    ]).catch(() => [null, null] as const)
    if (!sent || !current || (!posted && !this.isPostingToThread(sessionId))) {
      return this.convergeSettled(sessionId, itemId, cloudId, UNREADABLE)
    }
    const change = slackMirrorChange(sent, current, record.edited === true)
    let answer: ConnectorResult<unknown> = { ok: true, value: undefined }
    if (!posted && change !== 'replace') {
      // A failed earlier send finishes first, so a half-posted one is found, never posted twice.
      answer = await postSlackMirrorMessage(call, {
        clientMessageId: cloudId,
        conversation,
        body: sent,
        orcaName: this.deps.orcaName()
      })
    }
    if (!answer.ok || change === 'none') {
      return this.convergeSettled(sessionId, itemId, cloudId, answer)
    }
    const now = this.linkOfSession(sessionId)
    const key = now && slackMirrorPostKey(now.link, itemId, cloudId)
    const latest = key && now?.link.mirrorPosts?.[key]
    if (!now || !key || !latest || latest.deletePending) {
      return
    }
    if (key !== itemId) {
      return this.converge(sessionId, key, true)
    }
    const body: SlackMirrorDeleteBody = { v: 1, clientMessageId: cloudId, conversation }
    if (change === 'replace') {
      if (this.record(now, itemId, { ...latest, replacePending: true })) {
        await this.replace(sessionId, itemId, body, call)
      }
      return
    }
    if (!this.record(now, itemId, { ...latest, edited: true })) {
      return
    }
    try {
      await this.flushMirror(sessionId, cloudId)
    } catch {
      return this.convergeSettled(sessionId, itemId, cloudId, UNREADABLE)
    }
    const update: SlackMirrorUpdateBody = { ...body, text: slackMirrorContent(current).text }
    answer = await slackMirrorCall(call, 'update', update)
    this.convergeSettled(sessionId, itemId, cloudId, answer)
  }

  private async replace(
    sessionId: string,
    itemId: string,
    body: SlackMirrorDeleteBody,
    call: SlackMirrorCall
  ): Promise<void> {
    const cloudId = body.clientMessageId
    let liveId = cloudId
    try {
      // A lost delete reply must retry the delete, then post under the visible message's ID.
      await this.flushMirror(sessionId, cloudId)
      const removed = await slackMirrorCall(call, 'delete', body)
      if (!slackMirrorGone(removed)) {
        this.convergeSettled(sessionId, itemId, cloudId, removed)
        return
      }
      const linked = this.linkOfSession(sessionId)
      const key = linked && slackMirrorPostKey(linked.link, itemId, cloudId)
      const post = key && linked?.link.mirrorPosts?.[key]
      const freshId = key && clientMessageIdOf(key)
      if (!linked || !key || !post || !freshId || post.deletePending) {
        return
      }
      const words = await this.deps.readMessage(sessionId, freshId)
      const current = this.linkOfSession(sessionId)
      const latest = current?.link.mirrorPosts?.[key]
      if (
        !current ||
        !latest?.replacePending ||
        latest.deletePending ||
        slackMirrorCloudId(key, latest) !== cloudId ||
        !words
      ) {
        this.convergeSettled(sessionId, key, cloudId, UNREADABLE)
        return
      }
      const { clientMessageId: _old, replacePending: _replacing, edited: _edited, ...fresh } = post
      if (this.record(current, key, { ...fresh, state: 'posting', at: Date.now() })) {
        liveId = freshId
        await this.flushMirror(sessionId, cloudId, freshId)
        await this.post(sessionId, key, freshId, words)
      }
    } catch {
      const current = this.linkOfSession(sessionId)
      const key = current && slackMirrorPostKey(current.link, itemId, liveId)
      if (current && key) {
        this.failed(current, key, 'transient')
      }
    }
  }

  private convergeSettled(
    sessionId: string,
    itemId: string,
    cloudId: string,
    answer: ConnectorResult<unknown>
  ): void {
    const linked = this.linkOfSession(sessionId)
    const key = linked && slackMirrorPostKey(linked.link, itemId, cloudId)
    if (!linked || !key) {
      return
    }
    if (key !== itemId) {
      // Handed over again meanwhile: it converges to that send's words instead.
      void this.converge(sessionId, key, answer.ok)
      return
    }
    if (answer.ok) {
      const next = settledSlackMirrorPost(linked.link.mirrorPosts?.[key], { state: 'posted' })
      this.settled(linked, key, next)
    } else if (answer.error === 'deleted') {
      // Deleted from Slack meanwhile: it stays deleted.
      this.settled(linked, key, null)
    } else {
      this.failed(linked, key, answer.error ?? 'transient')
    }
  }
}
