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
  withSlackMirrorPost
} from '../../shared/connectors/slack-mirror-state'
import {
  allLinks,
  findLinksForSession,
  sameConversation,
  writeLink,
  type ExternalConversationLinkStore,
  type LinkedConversation
} from './external-conversation-links'
import {
  postsWaiting,
  releaseHeldTurnEnds,
  withHeldTurnEnd,
  type ConversationTurnEnd
} from './slack-mirror-held'

/** A turn some of whose messages posted: its end goes once those posts settled. */
export type SlackMirrorTurn = { release: (event: ConversationTurnEnd) => void }

export type MirrorLinkTarget = Pick<ExternalConversationLink, 'source' | 'externalId'>

export function mirrorLinkTarget(link: MirrorLinkTarget): MirrorLinkTarget {
  return { source: link.source, externalId: link.externalId }
}

export type SlackMirrorLinkDeps = {
  store: ExternalConversationLinkStore
  /** Non-Slack links handled by a direct connector transport (e.g. local Feishu/Lark threads). */
  accepts?: (link: ExternalConversationLink) => boolean
  /** Tells the watching connector a turn's end; false while none watches, so it stays held. */
  emitTurnEnd: (event: ConversationTurnEnd) => boolean
  /** Link facts changed, so clients reread the workspace. */
  onLinked?: () => void
}

export class SlackMirrorLinks {
  private readonly turnPosts = new Map<string, { target: MirrorLinkTarget; items: Set<string> }>()

  constructor(protected readonly deps: SlackMirrorLinkDeps) {
    // A post this process didn't start was cut short by a quit: it reads as failed, with Retry.
    for (const linked of allLinks(deps.store)) {
      const posting = Object.entries(linked.link.mirrorPosts ?? {}).filter(
        ([, post]) => post.state === 'posting'
      )
      let link = linked.link
      for (const [itemId] of posting) {
        const failed = { state: 'failed' as const, at: Date.now(), error: 'interrupted' }
        link = { ...link, mirrorPosts: withSlackMirrorPost(link.mirrorPosts, itemId, failed) }
      }
      if (posting.length > 0) {
        this.write(linked, link)
      }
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

  protected trackTurnPost(sessionId: string, target: MirrorLinkTarget, itemId: string): void {
    const existing = this.turnPosts.get(sessionId)
    const items =
      existing && sameConversation(existing.target, target) ? existing.items : new Set<string>()
    items.add(itemId)
    this.turnPosts.set(sessionId, { target, items })
  }

  /** Whether the thread saw the chat's running turn: one of its messages is posted or posting, not
   *  failed or dismissed. A restart ends the turn (its continuation is Orca's), so memory suffices. */
  turnPosted(sessionId: string, target?: MirrorLinkTarget): boolean {
    const tracked = this.turnPosts.get(sessionId)
    if (!tracked || (target && !sameConversation(tracked.target, target))) {
      return false
    }
    const posts = this.linkOfTarget(sessionId, tracked.target)?.link.mirrorPosts ?? {}
    return [...tracked.items].some((itemId) => {
      const state = posts[itemId]?.state
      return state === 'posting' || state === 'posted'
    })
  }

  /** The chat's turn ended: null when none of its messages posted, so its reply stays in Orca. */
  turnEnded(sessionId: string, target?: MirrorLinkTarget): SlackMirrorTurn | null {
    const tracked = this.turnPosts.get(sessionId)
    this.turnPosts.delete(sessionId)
    if (
      !tracked ||
      tracked.items.size === 0 ||
      (target && !sameConversation(tracked.target, target))
    ) {
      return null
    }
    const posts = [...tracked.items]
    return {
      release: (event) => {
        if (!sameConversation(event.conversation, tracked.target)) {
          return
        }
        const linked = this.linkOfTarget(sessionId, tracked.target)
        if (!linked) {
          return
        }
        const waiting = postsWaiting(linked.link, posts)
        if (waiting.length === 0 && this.deps.emitTurnEnd(event)) {
          return
        }
        this.write(linked, withHeldTurnEnd(linked.link, event, waiting))
      }
    }
  }

  /** Gives up on a failed post: it leaves no line, and its turn's reply posts alone. */
  dismiss(sessionId: string, itemId: string): boolean {
    const linked = this.linkOfSession(sessionId)
    if (linked?.link.mirrorPosts?.[itemId]?.state !== 'failed') {
      return false
    }
    this.settled(linked, itemId, null)
    return true
  }

  /** Turns posting on or off for the chat's next messages; a blocked thread stays off. */
  setMirror(sessionId: string, on: boolean): boolean {
    const linked = this.linkOfSession(sessionId)
    if (!linked || !this.accepts(linked.link) || (on && linked.link.mirrorBlocked)) {
      return false
    }
    if (linked.link.mirror !== on || !linked.link.mirrorChosen) {
      this.write(linked, { ...linked.link, mirror: on, mirrorChosen: true })
    }
    return true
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

  protected record(linked: LinkedConversation, itemId: string, post: SlackMirrorPost | null): void {
    this.write(linked, {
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

  protected accepts(link: ExternalConversationLink): boolean {
    return slackMirrorAvailable(link) || this.deps.accepts?.(link) === true
  }

  /** The chat's own mirrored thread link; a bot's Chat (which answers DMs) has none. */
  protected linkOfSession(sessionId: string): LinkedConversation | null {
    return (
      findLinksForSession(this.deps.store, sessionId).find(({ link }) => this.accepts(link)) ?? null
    )
  }

  /** Re-resolves the exact link that started an async mirror operation; null if removed or replaced. */
  protected linkOfTarget(sessionId: string, target: MirrorLinkTarget): LinkedConversation | null {
    return (
      findLinksForSession(this.deps.store, sessionId).find(
        ({ link }) =>
          this.accepts(link) &&
          link.source === target.source &&
          link.externalId === target.externalId
      ) ?? null
    )
  }
}
