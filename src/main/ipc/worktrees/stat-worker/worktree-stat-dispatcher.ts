import {
  WORKTREE_STAT_CAPACITY,
  type WorktreeStatMessage,
  type WorktreeStatReply,
  type WorktreeStatRequest
} from './worktree-stat-protocol'
import { WorktreeStatQueries } from './worktree-stat-queries'

const statScope = (request: WorktreeStatRequest): string =>
  request.type === 'directory'
    ? `directory:${request.path}`
    : request.type === 'folder-markers'
      ? request.type
      : `git:${request.owner}`

export function createWorktreeStatDispatcher(queries = new WorktreeStatQueries()) {
  const scopes = new Set<string>()
  const inFlight = new Map<number, { stop: AbortController; owner?: number }>()
  return async (message: WorktreeStatMessage): Promise<WorktreeStatReply | undefined> => {
    if (message.type === 'read-active') {
      return { id: message.id, active: inFlight.has(message.id) }
    }
    if (message.type === 'cancel') {
      inFlight.get(message.id)?.stop.abort()
      return
    }
    if (message.type === 'forget') {
      queries.forget(message.owner)
      inFlight.forEach((read) => read.owner === message.owner && read.stop.abort())
      return
    }
    const { id } = message
    const scope = statScope(message)
    if (scopes.has(scope)) {
      return { id, ok: false, error: 'Worktree stat worker already has pending reads' }
    }
    if (scopes.size >= 16) {
      return { id, ok: false, error: WORKTREE_STAT_CAPACITY }
    }
    const stop = new AbortController()
    scopes.add(scope)
    inFlight.set(id, { stop, owner: 'owner' in message ? message.owner : undefined })
    try {
      const result = await queries.run(message, id, stop.signal)
      return { id, ok: true, result }
    } catch (error) {
      return { id, ok: false, error: error instanceof Error ? error.message : String(error) }
    } finally {
      scopes.delete(scope)
      inFlight.delete(id)
    }
  }
}
