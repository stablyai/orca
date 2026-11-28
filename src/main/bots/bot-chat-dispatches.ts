// Follows a bot's Dispatches from the chats that started them through the workers they started in turn.
import {
  botChatTreeDispatchIds,
  type BotChatTreeDispatch
} from '../../shared/bots/bot-chat-tree-model'
import {
  DispatchLinkFrontier,
  WORKER_CHAIN_MAX_DEPTH,
  walkDispatchLinks,
  type DispatchLinkCreators
} from '../runtime/orchestration/db/dispatch-context/dispatch-link-walk'
import type { DispatchCreatorLink } from '../runtime/orchestration/db/dispatch-context/dispatch-links-by-id'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'

/** A walk's Dispatches by the depth each was first reached at, as the orchestration reader returns them. */
export type DispatchLinkLevels = readonly (readonly DispatchCreatorLink[])[]

/** Every Dispatch the bot's chats started, and the ones their workers started in turn, each with its
 *  chat; kept so a changed or new Dispatch updates it in place instead of a walk of the whole history.
 *  The history walk itself runs on the orchestration reader thread; this places the levels it returns. */
export class BotDispatchPlacement {
  private readonly found = new Map<string, { dispatch: BotChatTreeDispatch; depth: number }>()
  // A worker's own session or pane, by the chat its first ancestor credits, and its depth.
  private readonly frontier = new DispatchLinkFrontier<string | null>()
  private readonly creatorSessions: ReadonlySet<string>
  private readonly creatorPanes: ReadonlySet<string>

  constructor(
    private readonly chatOfSession: (sessionId: string) => string | null,
    private readonly chatOfPaneKey: (paneKey: string) => string | null,
    creators: DispatchLinkCreators
  ) {
    this.creatorSessions = new Set(creators.orcaSessionIds)
    this.creatorPanes = new Set(creators.paneKeys)
  }

  /** The bot's chats' sessions and panes, where a walk of its history starts. */
  creators(): DispatchLinkCreators {
    return { orcaSessionIds: [...this.creatorSessions], paneKeys: [...this.creatorPanes] }
  }

  /** Places a walk of the history from `creators()`, as the reader thread found it level by level. */
  placeLevels(levels: DispatchLinkLevels): this {
    this.follow(this.creators(), 0, (_level, depth) => levels[depth] ?? [])
    return this
  }

  /** Walks the history on this thread; for tests and benchmarks that compare against the reader's walk. */
  walk(db: OrchestrationDb): this {
    this.follow(this.creators(), 0, (level) => db.listDispatchLinksCreatedByAny(level))
    return this
  }

  private follow(
    creators: DispatchLinkCreators,
    fromDepth: number,
    read: (level: DispatchLinkCreators, depth: number) => readonly DispatchCreatorLink[]
  ): void {
    walkDispatchLinks(this.frontier, creators, fromDepth, {
      read,
      credit: (link, depth) => this.creditedChat(link, depth),
      reached: (link, depth, chatId) => {
        this.found.set(link.id, { dispatch: dispatchOf(link, chatId), depth })
      }
    })
  }

  private creditedChat(link: DispatchCreatorLink, depth: number): string | null {
    const { creatorOrcaSessionId: session, creatorPaneKey: pane } = link
    if (depth === 0) {
      return (
        (session ? this.chatOfSession(session) : null) ?? (pane ? this.chatOfPaneKey(pane) : null)
      )
    }
    return (
      (session ? this.frontier.sessions.get(session)?.credit : undefined) ??
      (pane ? this.frontier.panes.get(pane)?.credit : undefined) ??
      null
    )
  }

  /** The depth a Dispatch with this creator sits at under the bot, or null when it is none of the bot's. */
  private depthOf(link: DispatchCreatorLink): number | null {
    const { creatorOrcaSessionId: session, creatorPaneKey: pane } = link
    if ((session && this.creatorSessions.has(session)) || (pane && this.creatorPanes.has(pane))) {
      return 0
    }
    const worker =
      (session ? this.frontier.sessions.get(session) : undefined) ??
      (pane ? this.frontier.panes.get(pane) : undefined)
    return worker && worker.depth < WORKER_CHAIN_MAX_DEPTH ? worker.depth : null
  }

  has(dispatchId: string): boolean {
    return this.found.has(dispatchId)
  }

  /** A Dispatch re-read after a change: a known one takes its new state (and its new worker's
   *  Dispatches), a new one of the bot's joins. `none` when it is none of the bot's; `same` when it
   *  shows nothing new. */
  apply(db: OrchestrationDb, link: DispatchCreatorLink): 'none' | 'same' | 'changed' {
    const known = this.found.get(link.id)
    const depth = known?.depth ?? this.depthOf(link)
    if (depth === null) {
      return 'none'
    }
    const chatId = known ? known.dispatch.chatId : this.creditedChat(link, depth)
    const next: DispatchLinkCreators = { orcaSessionIds: [], paneKeys: [] }
    this.found.set(link.id, { dispatch: dispatchOf(link, chatId), depth })
    this.frontier.reach(link, depth, chatId, next)
    // A new worker's own Dispatches: a frontier of one or two keys, read here by the creator index.
    if (next.orcaSessionIds.length > 0 || next.paneKeys.length > 0) {
      this.follow(next, depth + 1, (level) => db.listDispatchLinksCreatedByAny(level))
      return 'changed'
    }
    const placed = this.found.get(link.id)?.dispatch
    return known && JSON.stringify(known.dispatch) === JSON.stringify(placed) ? 'same' : 'changed'
  }

  dispatches(): BotChatTreeDispatch[] {
    return [...this.found.values()].map((entry) => entry.dispatch)
  }

  /** Every session and pane whose Dispatches are the bot's: its chats' and its workers'. */
  creatorKeys(): { sessions: string[]; panes: string[] } {
    return {
      sessions: [...this.creatorSessions, ...this.frontier.sessions.keys()],
      panes: [...this.creatorPanes, ...this.frontier.panes.keys()]
    }
  }

  /** The worktrees the bot's workers ran in. */
  worktreeIds(): string[] {
    return [...this.found.values()].flatMap((entry) =>
      entry.dispatch.worktreeId ? [entry.dispatch.worktreeId] : []
    )
  }
}

function dispatchOf(link: DispatchCreatorLink, chatId: string | null): BotChatTreeDispatch {
  const settled =
    link.status === 'completed' || link.status === 'failed' || link.status === 'circuit_broken'
  return {
    id: link.id,
    chatId,
    settled,
    // A stop or an abandon is the user's call, not a failure.
    failed:
      (link.status === 'failed' &&
        link.lastFailure !== 'stopped' &&
        link.lastFailure !== 'abandoned') ||
      link.status === 'circuit_broken',
    at: link.at,
    ...(settled && !link.completedAtKnown ? { undated: true as const } : {}),
    worktreeId: link.worktreeId,
    ...(link.title ? { title: link.title } : {}),
    ...(link.serverEnvironmentId ? { serverEnvironmentId: link.serverEnvironmentId } : {}),
    ...(link.serverAgent ? { agent: link.serverAgent } : {})
  }
}

/** Every Dispatch the bot's chats started, and the ones their workers started in turn, each with its chat. */
export function botDispatches(
  db: OrchestrationDb,
  chatOfSession: (sessionId: string) => string | null,
  chatOfPaneKey: (paneKey: string) => string | null,
  creators: DispatchLinkCreators
): BotChatTreeDispatch[] {
  return new BotDispatchPlacement(chatOfSession, chatOfPaneKey, creators).walk(db).dispatches()
}

/** The Dispatches whose worker records a tree read needs. A paired server's own Dispatch has none
 *  here (its row is its Dispatch's), so asking would defeat the settled-worker cache every read. */
export function workerRecordDispatchIds(
  ...args: Parameters<typeof botChatTreeDispatchIds>
): string[] {
  const serverOwned = new Set(
    args[1].flatMap((entry) => (entry.dispatch.serverEnvironmentId ? [entry.dispatch.id] : []))
  )
  return botChatTreeDispatchIds(...args).filter((id) => !serverOwned.has(id))
}
