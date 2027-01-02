// Where each saved chat lives and when it was last used, folded from one host's naming and place frames.
import type {
  AgentSessionChatPlaces,
  AgentSessionStatusEvent
} from '#shared/agent-session/agent-session-wire'
import { createStructuredAgentSessionStatusDispatch } from './structured-agent-session-status-dispatch'

/** Shared by its chats, so none keeps its own workspace string; gone with the last of them. */
type PlacedWorkspace = { id: string; chats: number }
/** Updated in place: read entries, never use its identity as a change signal. */
export type StructuredAgentSessionChatPlaces = {
  revision: number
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
  revision: 0,
  workspaces: new Map(),
  byId: new Map()
})

const LIST_PARTS: unknown[] = [undefined, 'only', 'first', 'middle', 'last']

/** Whether a paired host's unchecked places can be read whole; they come only with a naming frame. */
function placesReadable(
  event: Extract<AgentSessionStatusEvent, { type: 'snapshot' }>,
  { workspaces, positions, part }: AgentSessionChatPlaces
): boolean {
  const notes: unknown = event.conversationNames ?? []
  return (
    Array.isArray(event.namingActiveSessionIds) &&
    LIST_PARTS.includes(part) &&
    Array.isArray(notes) &&
    Array.isArray(positions) &&
    Array.isArray(workspaces) &&
    positions.length === notes.length * 2 &&
    workspaces.every((id) => typeof id === 'string' && id) &&
    notes.every((note, i) => {
      const id: unknown = note?.sessionId
      const index = positions[i * 2]!
      const known = Number.isInteger(index) && index >= -1 && index < workspaces.length
      return typeof id === 'string' && id && known && Number.isFinite(positions[i * 2 + 1])
    })
  )
}

/** Writes `event` into `table`, adding the chats that arrived, left or moved to `changed`. */
function change(
  table: StructuredAgentSessionChatPlaces,
  event: AgentSessionStatusEvent,
  changed?: string[]
): void {
  if (event.type === 'snapshot' && event.chatPlaces) {
    const { workspaces, positions } = event.chatPlaces
    event.conversationNames?.forEach(({ sessionId: id }, i) => {
      const index = positions[i * 2]!
      const moved =
        index === -1 ? drop(table, id) : put(table, id, workspaces[index]!, positions[i * 2 + 1]!)
      if (moved) {
        changed?.push(id)
      }
    })
  } else if (event.type === 'place') {
    const { sessionId: id, workspaceId, lastUsedAt } = event
    // Unchecked from a paired host, like every frame.
    const readable =
      typeof id === 'string' &&
      id &&
      (workspaceId === null || (typeof workspaceId === 'string' && workspaceId)) &&
      Number.isFinite(lastUsedAt)
    if (
      readable &&
      (workspaceId === null ? drop(table, id) : put(table, id, workspaceId, lastUsedAt))
    ) {
      changed?.push(id)
    }
  } else if (event.type === 'status') {
    const { sessionId, workspaceId } = event.session
    const held = table.byId.get(sessionId)
    const valid = typeof workspaceId === 'string' && workspaceId
    // A late status never brings back a deleted chat, nor gives an age: its `updatedAt` is another clock.
    if (valid && held && put(table, sessionId, workspaceId, held.updatedAt)) {
      changed?.push(sessionId)
    }
  } else if (event.type === 'removed' && Array.isArray(event.deletedSessionIds)) {
    const deleted = new Set(event.deletedSessionIds)
    for (const id of event.sessionIds) {
      if (deleted.has(id) && drop(table, id)) {
        changed?.push(id)
      }
    }
  }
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
    /** Whether to take nothing from `event`, as its places cannot be read. A list missing that part
     *  is not shown, nor is what it was to replace. */
    refuses: (event: AgentSessionStatusEvent): boolean => {
      if (
        event.type !== 'snapshot' ||
        !event.chatPlaces ||
        placesReadable(event, event.chatPlaces)
      ) {
        return false
      }
      const { part } = event.chatPlaces
      if (part === 'first' || part === 'only' || (incoming && part !== undefined)) {
        show(null)
      }
      return true
    },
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
        if (incoming) {
          change(incoming, event)
          if (part === 'last' || part === 'only') {
            show(incoming)
            return
          }
        }
      } else {
        if (visible) {
          change(visible, event, renamed)
        }
        if (incoming) {
          change(incoming, event)
        }
      }
      if (visible && renamed.length > 0) {
        visible.revision += 1
        dispatch.emit(renamed)
      }
    }
  }
}
