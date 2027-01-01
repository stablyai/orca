// Follows a bot's Dispatches from the chats that started them through the workers they started in turn.
import {
  botChatTreeDispatchIds,
  type BotChatTreeDispatch
} from '#shared/bots/chat-tree/bot-chat-tree-model'
import type { DispatchCreatorLink } from '../../runtime/orchestration/db/dispatch-context/dispatch-links-by-id'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'

type Creators = { orcaSessionIds: string[]; paneKeys: string[] }

/** Every Dispatch the bot's chats started, and the ones their workers started in turn, each with its
 *  chat; kept so a changed or new Dispatch updates it in place instead of a walk of the whole history. */
export class BotDispatchPlacement {
  private readonly found = new Map<string, { dispatch: BotChatTreeDispatch; depth: number }>()
  private readonly live = new Map<string, BotChatTreeDispatch>()
  // A worker's own session or pane, by the chat its first ancestor credits, and its depth.
  private readonly workerSessions = new Map<string, { chatId: string | null; depth: number }>()
  private readonly workerPanes = new Map<string, { chatId: string | null; depth: number }>()
  private readonly creatorSessions: Set<string>
  private readonly creatorPanes: Set<string>

  constructor(
    private readonly chatOfSession: (sessionId: string) => string | null,
    private readonly chatOfPaneKey: (paneKey: string) => string | null,
    creators: Creators
  ) {
    this.creatorSessions = new Set(creators.orcaSessionIds)
    this.creatorPanes = new Set(creators.paneKeys)
  }

  /** Walks the history from the bot's chats, breadth first, as deep as a worker chain is followed. */
  walk(db: OrchestrationDb): this {
    this.walkFrom(
      db,
      { orcaSessionIds: [...this.creatorSessions], paneKeys: [...this.creatorPanes] },
      0
    )
    return this
  }

  /** Adds newly created depth-0 creators and walks only their dispatches. Returns false if any
   *  creator, placed dispatch, or discovered worker was already known (requires a full BFS walk). */
  addCreators(db: OrchestrationDb, creators: Creators, added?: (id: string) => void): boolean {
    for (const sessionId of creators.orcaSessionIds) {
      if (this.creatorSessions.has(sessionId) || this.workerSessions.has(sessionId)) {
        return false
      }
    }
    for (const paneKey of creators.paneKeys) {
      if (this.creatorPanes.has(paneKey) || this.workerPanes.has(paneKey)) {
        return false
      }
    }
    for (const sessionId of creators.orcaSessionIds) {
      this.creatorSessions.add(sessionId)
    }
    for (const paneKey of creators.paneKeys) {
      this.creatorPanes.add(paneKey)
    }
    if (creators.orcaSessionIds.length > 0 || creators.paneKeys.length > 0) {
      return this.walkFrom(db, creators, 0, added, true)
    }
    return true
  }

  private collides(link: DispatchCreatorLink): boolean {
    return (
      this.found.has(link.id) ||
      (!!link.assigneeOrcaSessionId && this.workerSessions.has(link.assigneeOrcaSessionId)) ||
      (!!link.assigneePaneKey && this.workerPanes.has(link.assigneePaneKey))
    )
  }

  private walkFrom(
    db: OrchestrationDb,
    creators: Creators,
    fromDepth: number,
    added?: (id: string) => void,
    rejectCollisions = false
  ): boolean {
    let frontier = creators
    let depth = fromDepth
    while (frontier.orcaSessionIds.length || frontier.paneKeys.length) {
      const next: Creators = { orcaSessionIds: [], paneKeys: [] }
      for (const link of db.dispatches.listDispatchLinksCreatedByAny(frontier)) {
        if (rejectCollisions && this.collides(link)) {
          return false
        }
        if (this.found.has(link.id)) {
          continue
        }
        this.place(link, depth, this.creditedChat(link, depth), next)
        added?.(link.id)
      }
      depth += 1
      frontier = next
    }
    return true
  }

  private place(link: DispatchCreatorLink, depth: number, chatId: string | null, next: Creators) {
    const dispatch = dispatchOf(link, chatId)
    this.found.set(link.id, { dispatch, depth })
    if (dispatch.settled) {
      this.live.delete(link.id)
    } else {
      this.live.set(link.id, dispatch)
    }
    // Reusing a worker does not transfer its nested dispatches to the later caller.
    if (link.reassigned) {
      return
    }
    if (link.assigneeOrcaSessionId && !this.workerSessions.has(link.assigneeOrcaSessionId)) {
      this.workerSessions.set(link.assigneeOrcaSessionId, { chatId, depth: depth + 1 })
      next.orcaSessionIds.push(link.assigneeOrcaSessionId)
    }
    if (link.assigneePaneKey && !this.workerPanes.has(link.assigneePaneKey)) {
      this.workerPanes.set(link.assigneePaneKey, { chatId, depth: depth + 1 })
      next.paneKeys.push(link.assigneePaneKey)
    }
  }

  private creditedChat(link: DispatchCreatorLink, depth: number): string | null {
    const { creatorOrcaSessionId: session, creatorPaneKey: pane } = link
    if (depth === 0) {
      return (
        (session ? this.chatOfSession(session) : null) ?? (pane ? this.chatOfPaneKey(pane) : null)
      )
    }
    return (
      (session ? this.workerSessions.get(session)?.chatId : undefined) ??
      (pane ? this.workerPanes.get(pane)?.chatId : undefined) ??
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
      (session ? this.workerSessions.get(session) : undefined) ??
      (pane ? this.workerPanes.get(pane) : undefined)
    return worker?.depth ?? null
  }

  has(dispatchId: string): boolean {
    return this.found.has(dispatchId)
  }

  /** Whether deleting these Dispatches changes this: it placed one, or a later one that reused the
   *  worker of a deleted one and may now be that worker's first. */
  losesTo(dispatchIds: ReadonlySet<string>, workerSessionIds: ReadonlySet<string>): boolean {
    for (const [id, { dispatch }] of this.found) {
      if (
        dispatchIds.has(id) ||
        (dispatch.reassigned &&
          dispatch.workerSessionId &&
          workerSessionIds.has(dispatch.workerSessionId))
      ) {
        return true
      }
    }
    return false
  }

  dispatchIds(): Iterable<string> {
    return this.found.keys()
  }

  /** A Dispatch re-read after a change: a known one takes its new state (and its new worker's
   *  Dispatches), a new one of the bot's joins. `none` when it is none of the bot's; `same` when it
   *  shows nothing new. */
  apply(
    db: OrchestrationDb,
    link: DispatchCreatorLink,
    added: (id: string) => void
  ): 'none' | 'same' | 'changed' {
    const known = this.found.get(link.id)
    const depth = known?.depth ?? this.depthOf(link)
    if (depth === null) {
      return 'none'
    }
    const chatId = known ? known.dispatch.chatId : this.creditedChat(link, depth)
    const next: Creators = { orcaSessionIds: [], paneKeys: [] }
    this.place(link, depth, chatId, next)
    if (!known) {
      added(link.id)
    }
    if (next.orcaSessionIds.length > 0 || next.paneKeys.length > 0) {
      this.walkFrom(db, next, depth + 1, added)
      return 'changed'
    }
    const placed = this.found.get(link.id)?.dispatch
    return known && JSON.stringify(known.dispatch) === JSON.stringify(placed) ? 'same' : 'changed'
  }

  dispatches(): BotChatTreeDispatch[] {
    return [...this.found.values()].map((entry) => entry.dispatch)
  }

  /** The unsettled ones, without a walk of the settled history. */
  liveDispatches(): Iterable<BotChatTreeDispatch> {
    return this.live.values()
  }

  /** Every session and pane whose Dispatches are the bot's: its chats' and its workers'. */
  creatorKeys(): { sessions: string[]; panes: string[] } {
    return {
      sessions: [...this.creatorSessions, ...this.workerSessions.keys()],
      panes: [...this.creatorPanes, ...this.workerPanes.keys()]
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
    startedAt: link.startedAt,
    ...(settled && !link.completedAtKnown ? { undated: true as const } : {}),
    worktreeId: link.worktreeId,
    ...(link.title ? { title: link.title } : {}),
    ...(link.serverEnvironmentId ? { serverEnvironmentId: link.serverEnvironmentId } : {}),
    ...(link.workerHostEnvironmentId ? { hostEnvironmentId: link.workerHostEnvironmentId } : {}),
    ...(link.serverAgent ? { agent: link.serverAgent } : {}),
    ...(link.reassigned ? { reassigned: true as const } : {}),
    ...(link.assigneeOrcaSessionId ? { workerSessionId: link.assigneeOrcaSessionId } : {}),
    ...(link.assigneePaneKey ? { workerPaneKey: link.assigneePaneKey } : {})
  }
}

/** Every Dispatch the bot's chats started, and the ones their workers started in turn, each with its chat. */
export function botDispatches(
  db: OrchestrationDb,
  chatOfSession: (sessionId: string) => string | null,
  chatOfPaneKey: (paneKey: string) => string | null,
  creators: Creators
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
