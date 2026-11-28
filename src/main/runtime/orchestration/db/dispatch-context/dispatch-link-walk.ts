// The walk from a bot's chats through the Dispatches they started and the workers those started in turn.
// Electron-free: the orchestration reader thread walks the history with it, and main replays the levels it
// returns and follows a changed Dispatch's new worker by the same frontier, so the two cannot drift.
import type { OrchestrationDbConnection } from '../orchestration-db'
import {
  DISPATCH_LINK_COLUMNS,
  DISPATCH_LINK_JOINS,
  REMOTE_DISPATCH_LINK_COLUMNS,
  REMOTE_DISPATCH_LINK_JOINS,
  dispatchLinkRows,
  type DispatchCreatorLink
} from './dispatch-links-by-id'

/** How deep a worker's own workers are followed back to the chat that started the first. */
export const WORKER_CHAIN_MAX_DEPTH = 8

export type DispatchLinkCreators = { orcaSessionIds: string[]; paneKeys: string[] }

// UNION ALL: a deduping UNION would sort every row of a long history through four temporary b-trees.
// The pane arms skip rows the session arms already matched; a Dispatch joined to several worker rows can
// still come back more than once, and the walk keeps the first by id.
export const DISPATCH_LINKS_CREATED_BY_ANY_SQL = `
  SELECT ${DISPATCH_LINK_COLUMNS} FROM dispatch_contexts d ${DISPATCH_LINK_JOINS}
  WHERE d.creator_orca_session_id IN (SELECT value FROM json_each(?1))
  UNION ALL
  SELECT ${DISPATCH_LINK_COLUMNS} FROM dispatch_contexts d ${DISPATCH_LINK_JOINS}
  WHERE d.creator_pane_key IN (SELECT value FROM json_each(?2))
    AND (d.creator_orca_session_id IS NULL OR d.creator_orca_session_id NOT IN (SELECT value FROM json_each(?1)))
  UNION ALL
  SELECT ${REMOTE_DISPATCH_LINK_COLUMNS} FROM remote_dispatches rd ${REMOTE_DISPATCH_LINK_JOINS}
  WHERE rd.creator_orca_session_id IN (SELECT value FROM json_each(?1))
  UNION ALL
  SELECT ${REMOTE_DISPATCH_LINK_COLUMNS} FROM remote_dispatches rd ${REMOTE_DISPATCH_LINK_JOINS}
  WHERE rd.creator_pane_key IN (SELECT value FROM json_each(?2))
    AND (rd.creator_orca_session_id IS NULL OR rd.creator_orca_session_id NOT IN (SELECT value FROM json_each(?1)))`

/** Every Dispatch these chats or panes created, of any age, here or on a paired server that runs it as
 *  its own; not deduped by id (see the query). */
export function readDispatchLinksCreatedByAny(
  connection: OrchestrationDbConnection,
  creators: { orcaSessionIds: readonly string[]; paneKeys: readonly string[] }
): DispatchCreatorLink[] {
  if (creators.orcaSessionIds.length === 0 && creators.paneKeys.length === 0) {
    return []
  }
  return dispatchLinkRows(
    connection.db
      .prepare(DISPATCH_LINKS_CREATED_BY_ANY_SQL)
      .all(JSON.stringify(creators.orcaSessionIds), JSON.stringify(creators.paneKeys))
  )
}

type Worker<Credit> = { credit: Credit; depth: number }

/** The Dispatches a walk reached, and each worker's session and pane with the depth its own Dispatches
 *  sit at and the credit (its first ancestor's chat) it carries. */
export class DispatchLinkFrontier<Credit> {
  private readonly reached = new Set<string>()
  readonly sessions = new Map<string, Worker<Credit>>()
  readonly panes = new Map<string, Worker<Credit>>()

  has(dispatchId: string): boolean {
    return this.reached.has(dispatchId)
  }

  /** Reaches a Dispatch at `depth`; its worker's session and pane, unless reached before, join `next`. */
  reach(
    link: DispatchCreatorLink,
    depth: number,
    credit: Credit,
    next: DispatchLinkCreators
  ): void {
    this.reached.add(link.id)
    if (link.assigneeOrcaSessionId && !this.sessions.has(link.assigneeOrcaSessionId)) {
      this.sessions.set(link.assigneeOrcaSessionId, { credit, depth: depth + 1 })
      next.orcaSessionIds.push(link.assigneeOrcaSessionId)
    }
    if (link.assigneePaneKey && !this.panes.has(link.assigneePaneKey)) {
      this.panes.set(link.assigneePaneKey, { credit, depth: depth + 1 })
      next.paneKeys.push(link.assigneePaneKey)
    }
  }
}

export type DispatchLinkWalkStep<Credit> = {
  /** The Dispatches a level's creators made, at that depth. */
  read: (creators: DispatchLinkCreators, depth: number) => readonly DispatchCreatorLink[]
  credit: (link: DispatchCreatorLink, depth: number) => Credit
  /** A Dispatch reached for the first time. */
  reached?: (link: DispatchCreatorLink, depth: number, credit: Credit) => void
}

/** Breadth first from `creators` at `fromDepth`, as deep as a worker chain is followed. */
export function walkDispatchLinks<Credit>(
  frontier: DispatchLinkFrontier<Credit>,
  creators: DispatchLinkCreators,
  fromDepth: number,
  step: DispatchLinkWalkStep<Credit>
): void {
  let level = creators
  for (let depth = fromDepth; depth < WORKER_CHAIN_MAX_DEPTH; depth += 1) {
    const next: DispatchLinkCreators = { orcaSessionIds: [], paneKeys: [] }
    for (const link of step.read(level, depth)) {
      if (frontier.has(link.id)) {
        continue
      }
      const credit = step.credit(link, depth)
      step.reached?.(link, depth, credit)
      frontier.reach(link, depth, credit, next)
    }
    if (next.orcaSessionIds.length === 0 && next.paneKeys.length === 0) {
      break
    }
    level = next
  }
}

/** The reader thread's walk of the whole history from `creators`, inside the one snapshot its read runs
 *  in: each Dispatch once, under the depth it was first reached at. */
export function readDispatchLinkWalk(
  connection: OrchestrationDbConnection,
  creators: DispatchLinkCreators
): DispatchCreatorLink[][] {
  const levels: DispatchCreatorLink[][] = []
  walkDispatchLinks(new DispatchLinkFrontier<null>(), creators, 0, {
    read: (level) => readDispatchLinksCreatedByAny(connection, level),
    credit: () => null,
    reached: (link, depth) => {
      const level = levels[depth] ?? []
      levels[depth] = level
      level.push(link)
    }
  })
  return levels
}
