// The Slack mirror's facts on each chat's link: its posts' states and the turn ends held for them.
import type {
  ExternalConversationLink,
  SlackMirrorBlocked,
  SlackMirrorPost
} from '../../shared/connectors/external-conversation-link'
import type { SlackMirrorStatus } from '../../shared/connectors/connector-slack-mirror-contract'
import {
  slackMirrorAvailable,
  slackMirrorBlockOf,
  slackMirrorPosts,
  withSlackMirrorPost
} from '../../shared/connectors/slack-mirror-state'
import {
  allLinks,
  findLinksForSession,
  writeLink,
  type ExternalConversationLinkStore,
  type LinkedConversation
} from './external-conversation-links'
import { releaseHeldTurnEnds, withHeldTurnEnd, type ConversationTurnEnd } from './slack-mirror-held'
import type { JournalReadmittedId } from '../native-chat/agent-session-journal/journal-input-reads'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { clientMessageIdOf } from './slack-mirror-link-keys'
import { movedSlackMirrorPost } from './slack-mirror-handover'

export type SlackMirrorLinkDeps = {
  store: ExternalConversationLinkStore
  /** Tells the watching connector a turn's end; false while none watches, so it stays held. */
  emitTurnEnd: (event: ConversationTurnEnd) => boolean
  /** Link facts changed, so clients reread the workspace. */
  onLinked?: () => void
  readmittedIds?: (sessionId: string, ids: readonly string[]) => Promise<JournalReadmittedId[]>
  flush?: (linked: LinkedConversation, previousCloudId: string, cloudId: string) => Promise<unknown>
}

export class SlackMirrorLinks {
  private readonly restoringDisplay = new WeakMap<ExternalConversationLink, Promise<void>>()

  constructor(protected readonly deps: SlackMirrorLinkDeps) {
    // A post this process didn't start was cut short by a quit: it reads as failed, with Retry.
    for (const linked of allLinks(deps.store)) {
      const posting = Object.entries(linked.link.mirrorPosts ?? {}).filter(
        ([, post]) => post.state === 'posting'
      )
      let link = linked.link
      for (const [itemId, post] of posting) {
        const failed = { ...post, state: 'failed' as const, at: Date.now(), error: 'interrupted' }
        link = { ...link, mirrorPosts: withSlackMirrorPost(link.mirrorPosts, itemId, failed) }
      }
      if (posting.length > 0) {
        this.write(linked, link)
      }
    }
  }

  /** An older build keeps canonical post keys but can strip the display association on a write. */
  restoreDisplay(sessionId: string): Promise<void> | undefined {
    const linked = this.linkOfSession(sessionId)
    const read = this.deps.readmittedIds
    if (!linked || !read || !linked.link.mirrorPosts) {
      return undefined
    }
    const pending = this.restoringDisplay.get(linked.link)
    if (pending) {
      return pending
    }
    const ids = Object.entries(linked.link.mirrorPosts).flatMap(([key, post]) => {
      const id = !post.firstAdmittedAs && !post.clientMessageId && clientMessageIdOf(key)
      return id ? [id] : []
    })
    if (!ids.length) {
      return undefined
    }
    const restore = read(sessionId, ids)
      .then((admissions) => this.keepRestoredDisplay(sessionId, linked, admissions))
      .catch(() => {
        this.restoringDisplay.delete(linked.link)
      })
    this.restoringDisplay.set(linked.link, restore)
    return restore
  }

  private keepRestoredDisplay(
    sessionId: string,
    before: LinkedConversation,
    admissions: readonly JournalReadmittedId[]
  ): void {
    const linked = this.linkOfSession(sessionId)
    if (
      !linked ||
      linked.link.externalId !== before.link.externalId ||
      linked.link.bot?.botId !== before.link.bot?.botId
    ) {
      return
    }
    let next = linked.link
    for (const { clientMessageId, firstAdmittedAs, latestAdmittedAs } of admissions) {
      const stored = agentJournalSubmissionKey(clientMessageId)
      const visible = agentJournalSubmissionKey(latestAdmittedAs)
      const post = next.mirrorPosts?.[stored]
      if (
        post &&
        !post.firstAdmittedAs &&
        !post.clientMessageId &&
        (stored === visible || !next.mirrorPosts?.[visible])
      ) {
        next = movedSlackMirrorPost(next, stored, visible, {
          ...post,
          firstAdmittedAs,
          ...(stored !== visible ? { clientMessageId, edited: true as const } : {})
        })
      }
    }
    if (next !== linked.link) {
      this.write(linked, next)
    }
  }

  /** Turn ends held while no connector watched, told once one does. */
  flushHeld(): void {
    for (const linked of allLinks(this.deps.store)) {
      if (linked.link.mirrorHeld?.length) {
        this.release(linked, null)
      }
    }
  }

  /** A post went (or was given up): its line changes, and turn ends that waited only on it go. */
  protected settled(
    linked: LinkedConversation,
    itemId: string,
    post: SlackMirrorPost | null
  ): void {
    const recorded = {
      ...linked.link,
      mirrorPosts: withSlackMirrorPost(linked.link.mirrorPosts, itemId, post)
    }
    this.release({ ...linked, link: recorded }, itemId)
  }

  private release(linked: LinkedConversation, itemId: string | null): void {
    const { link, ready } = releaseHeldTurnEnds(linked.link, itemId)
    const unsent = ready.filter((event) => !this.deps.emitTurnEnd(event))
    this.write(
      linked,
      unsent.reduce((kept, event) => withHeldTurnEnd(kept, event, []), link)
    )
  }

  protected record(
    linked: LinkedConversation,
    itemId: string,
    post: SlackMirrorPost | null
  ): boolean {
    return this.write(linked, {
      ...linked.link,
      mirrorPosts: withSlackMirrorPost(linked.link.mirrorPosts, itemId, post)
    })
  }

  /** A post that didn't go: its failed line, and the thread blocked when Slack says it can't take it. */
  protected failed(linked: LinkedConversation, itemId: string, error: string): void {
    const blocked = slackMirrorBlockOf(error)
    this.write(linked, {
      ...linked.link,
      ...(blocked ? { mirrorBlocked: blocked } : {}),
      mirrorPosts: withSlackMirrorPost(linked.link.mirrorPosts, itemId, {
        ...linked.link.mirrorPosts?.[itemId],
        state: 'failed',
        at: Date.now(),
        error: error.slice(0, 64)
      })
    })
  }

  /** Keeps what the thread can take: blocked or clear again, and whether it is Slack Connect. */
  protected keepStatus(linked: LinkedConversation, status: SlackMirrorStatus): void {
    const blocked: SlackMirrorBlocked | undefined =
      status.missing || status.archived
        ? 'thread_unavailable'
        : status.notInChannel
          ? 'not_in_channel'
          : undefined
    const { mirrorBlocked: _was, ...rest } = linked.link
    const next = {
      ...rest,
      ...(blocked ? { mirrorBlocked: blocked } : {}),
      mirrorExternal: status.external === true
    }
    if (
      next.mirrorBlocked !== linked.link.mirrorBlocked ||
      next.mirrorExternal !== linked.link.mirrorExternal
    ) {
      this.write(linked, next)
    }
  }

  protected write(linked: LinkedConversation, next: ExternalConversationLink): boolean {
    try {
      writeLink(this.deps.store, linked.workspace, next)
      this.deps.onLinked?.()
      return true
    } catch (error) {
      console.warn('[connectors] could not keep a Slack mirror fact', error)
      return false
    }
  }

  protected isPostingToThread(sessionId: string): boolean {
    const linked = this.linkOfSession(sessionId)
    return linked !== null && slackMirrorPosts(linked.link)
  }

  protected async flushMirror(
    sessionId: string,
    previousCloudId: string,
    cloudId = previousCloudId
  ): Promise<void> {
    const linked = this.linkOfSession(sessionId)
    if (!linked) {
      throw new Error('Slack thread changed before saving its mirror')
    }
    await this.deps.flush?.(linked, previousCloudId, cloudId)
  }

  /** The chat's own Slack thread link; a bot's Chat (which answers DMs) has none. */
  protected linkOfSession(sessionId: string): LinkedConversation | null {
    return (
      findLinksForSession(this.deps.store, sessionId).find(({ link }) =>
        slackMirrorAvailable(link)
      ) ?? null
    )
  }
}
