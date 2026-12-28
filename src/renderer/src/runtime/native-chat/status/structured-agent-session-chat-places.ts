// Where each saved chat lives and when it was last active, folded from one host's naming frames.
import type { AgentSessionStatusEvent } from '#shared/agent-session/agent-session-wire'
import { createStructuredAgentSessionStatusDispatch } from './structured-agent-session-status-dispatch'

/** Shared by its chats, so none keeps its own workspace string; gone with the last of them. */
type PlacedWorkspace = { id: string; chats: number }
/** Updated in place: read entries, never use its identity as a change signal. */
export type StructuredAgentSessionChatPlaces = {
  workspaces: Map<string, PlacedWorkspace>
  byId: Map<string, { workspace: PlacedWorkspace; updatedAt: number }>
}

function drop({ workspaces, byId }: StructuredAgentSessionChatPlaces, id: string): boolean {
  const workspace = byId.get(id)?.workspace
  if (workspace && --workspace.chats === 0) {
    workspaces.delete(workspace.id)
  }
  return byId.delete(id)
}

/** True when the chat is new here or moved; a newer time alone wakes nobody. */
function put(
  places: StructuredAgentSessionChatPlaces,
  id: string,
  workspaceId: string,
  updatedAt: number
): boolean {
  const held = places.byId.get(id)
  if (held?.workspace.id === workspaceId) {
    held.updatedAt = updatedAt
    return false
  }
  if (held) {
    drop(places, id)
  }
  const workspace = places.workspaces.get(workspaceId) ?? { id: workspaceId, chats: 0 }
  workspace.chats += 1
  places.workspaces.set(workspaceId, workspace)
  places.byId.set(id, { workspace, updatedAt })
  return true
}

const emptyPlaces = (): StructuredAgentSessionChatPlaces => ({
  workspaces: new Map(),
  byId: new Map()
})

/** Writes `event` into `table` and returns the chats that arrived, left or moved; null when a paired
 *  host's unchecked frame is malformed, by then perhaps half written. */
function change(
  table: StructuredAgentSessionChatPlaces,
  event: AgentSessionStatusEvent
): string[] | null {
  if (event.type === 'snapshot' && event.chatPlaces) {
    const { workspaces, positions } = event.chatPlaces
    const notes: unknown = event.conversationNames ?? []
    if (
      !(Array.isArray(notes) && Array.isArray(positions) && Array.isArray(workspaces)) ||
      positions.length !== notes.length * 2 ||
      !workspaces.every((id) => typeof id === 'string' && id)
    ) {
      return null
    }
    const changed: string[] = []
    for (let i = 0; i < notes.length; i += 1) {
      const id: unknown = notes[i]?.sessionId
      const index = positions[i * 2]!
      const updatedAt = positions[i * 2 + 1]!
      const known = Number.isInteger(index) && index >= -1 && index < workspaces.length
      if (typeof id !== 'string' || !id || !known || !Number.isFinite(updatedAt)) {
        return null
      }
      if (index === -1 ? drop(table, id) : put(table, id, workspaces[index]!, updatedAt)) {
        changed.push(id)
      }
    }
    return changed
  }
  if (event.type === 'status') {
    const { sessionId, workspaceId, updatedAt } = event.session
    const valid = typeof workspaceId === 'string' && workspaceId && Number.isFinite(updatedAt)
    // Only naming frames admit a chat, so a late status never brings back a deleted one.
    return valid && table.byId.has(sessionId) && put(table, sessionId, workspaceId, updatedAt)
      ? [sessionId]
      : []
  }
  if (event.type === 'removed' && Array.isArray(event.deletedSessionIds)) {
    const deleted = new Set(event.deletedSessionIds)
    return event.sessionIds.filter((id) => deleted.has(id) && drop(table, id))
  }
  return []
}

/** One host's places. A part of an opening list writes only to `incoming`, which its last part shows;
 *  every other event changes both. */
export function createStructuredAgentSessionChatPlaces() {
  const dispatch = createStructuredAgentSessionStatusDispatch()
  let visible: StructuredAgentSessionChatPlaces | null = null
  let incoming: StructuredAgentSessionChatPlaces | null = null
  let runtime: string | undefined
  const show = (next: StructuredAgentSessionChatPlaces | null): void => {
    const replaced = visible !== next
    visible = next
    incoming = null
    if (replaced) {
      dispatch.emit(null)
    }
  }
  return {
    get: () => visible,
    subscribe: dispatch.subscribe,
    clear: (): void => show(null),
    cutList: (): void => void (incoming = null),
    /** After the names, whose changed chats are `renamed`, so one wake covers both. */
    apply: (event: AgentSessionStatusEvent, renamed: string[], runtimeId = runtime): void => {
      const naming = event.type === 'snapshot' && event.namingActiveSessionIds !== undefined
      const part = naming ? event.chatPlaces?.part : undefined
      if (runtimeId !== runtime || (naming && !event.chatPlaces)) {
        runtime = runtimeId
        show(null)
      }
      if (part !== undefined) {
        incoming = part === 'first' || part === 'only' ? emptyPlaces() : incoming
        if (incoming && !change(incoming, event)) {
          show(null)
        } else if (incoming && (part === 'last' || part === 'only')) {
          show(incoming)
          return
        }
      } else if (!naming || change(emptyPlaces(), event)) {
        renamed.push(...((visible && change(visible, event)) ?? []))
        if (incoming) {
          change(incoming, event)
        }
      }
      if (visible && renamed.length > 0) {
        dispatch.emit(renamed)
      }
    }
  }
}
