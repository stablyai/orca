// Where each saved chat lives and when it was last active, folded from one host's naming frames.
import type {
  AgentSessionChatPlaces,
  AgentSessionStatusEvent
} from '#shared/agent-session/agent-session-wire'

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

/** One pass over a paired host's unchecked frame; null when any of it is malformed. */
function readFrame({ workspaces, positions }: AgentSessionChatPlaces, notes: unknown) {
  if (
    !(Array.isArray(notes) && Array.isArray(positions) && Array.isArray(workspaces)) ||
    positions.length !== notes.length * 2 ||
    !workspaces.every((id) => typeof id === 'string' && id)
  ) {
    return null
  }
  const places: StructuredAgentSessionChatPlaces = { workspaces: new Map(), byId: new Map() }
  const excluded: string[] = []
  for (let i = 0; i < notes.length; i += 1) {
    const id: unknown = notes[i]?.sessionId
    const index = positions[i * 2]!
    const updatedAt = positions[i * 2 + 1]!
    const known = Number.isInteger(index) && index >= -1 && index < workspaces.length
    if (typeof id !== 'string' || !id || !known || !Number.isFinite(updatedAt)) {
      return null
    }
    if (index === -1) {
      excluded.push(id)
    } else {
      put(places, id, workspaces[index]!, updatedAt)
    }
  }
  return { places, excluded }
}

/** The places after `event`: another object when the whole host changed, null when it sends none.
 *  `changed` collects chats that arrived, left or moved. */
export function applyStructuredAgentSessionChatPlaces(
  places: StructuredAgentSessionChatPlaces | null,
  event: AgentSessionStatusEvent,
  changed: string[]
): StructuredAgentSessionChatPlaces | null {
  if (event.type === 'snapshot' && event.namingActiveSessionIds !== undefined) {
    if (!event.chatPlaces) {
      return null
    }
    const { replace } = event.chatPlaces
    const frame = readFrame(event.chatPlaces, event.conversationNames ?? [])
    if (replace === true) {
      return frame && frame.places
    }
    if (places && frame && replace === undefined) {
      for (const [id, { workspace, updatedAt }] of frame.places.byId) {
        if (put(places, id, workspace.id, updatedAt)) {
          changed.push(id)
        }
      }
      changed.push(...frame.excluded.filter((id) => drop(places, id)))
    }
  } else if (places && event.type === 'status') {
    const { sessionId, workspaceId, updatedAt } = event.session
    const valid = typeof workspaceId === 'string' && workspaceId && Number.isFinite(updatedAt)
    // Only naming frames admit a chat, so a late status never brings back a deleted one.
    if (valid && places.byId.has(sessionId) && put(places, sessionId, workspaceId, updatedAt)) {
      changed.push(sessionId)
    }
  } else if (places && event.type === 'removed' && Array.isArray(event.deletedSessionIds)) {
    const deleted = new Set(event.deletedSessionIds)
    changed.push(...event.sessionIds.filter((id) => deleted.has(id) && drop(places, id)))
  }
  return places
}
