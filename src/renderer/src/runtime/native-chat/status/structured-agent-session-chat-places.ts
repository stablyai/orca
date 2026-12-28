// Where each saved chat lives and when it was last active, folded from one host's naming frames.
import type {
  AgentSessionChatPlaces,
  AgentSessionStatusEvent
} from '#shared/agent-session/agent-session-wire'

/** `[index into workspaces, updatedAt]`, so no chat keeps its own workspace string. */
type Position = [workspaceIndex: number, updatedAt: number]
/** Updated in place: read entries, never use its identity as a change signal. */
export type StructuredAgentSessionChatPlaces = {
  workspaces: string[]
  byId: Map<string, Position>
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
  const byId = new Map<string, Position>()
  const excluded: string[] = []
  for (let i = 0; i < notes.length; i += 1) {
    const id: unknown = notes[i]?.sessionId
    const index = positions[i * 2]!
    const updatedAt = positions[i * 2 + 1]!
    if (typeof id !== 'string' || !id || !Number.isFinite(updatedAt)) {
      return null
    }
    if (index === -1) {
      excluded.push(id)
    } else if (typeof workspaces[index] === 'string') {
      byId.set(id, [index, updatedAt])
    } else {
      return null
    }
  }
  return { places: { workspaces, byId }, excluded }
}

/** The places after `event`: another object when the whole host changed, null when it sends none.
 *  `changed` collects chats that arrived, left or moved; a newer time alone wakes nobody. */
export function applyStructuredAgentSessionChatPlaces(
  places: StructuredAgentSessionChatPlaces | null,
  event: AgentSessionStatusEvent,
  changed: string[]
): StructuredAgentSessionChatPlaces | null {
  const set = (id: string, workspaceId: string, updatedAt: number): void => {
    const held = places?.byId.get(id)
    if (held && places?.workspaces[held[0]] === workspaceId) {
      held[1] = updatedAt
    } else if (places) {
      const known = places.workspaces.indexOf(workspaceId)
      const index = known === -1 ? places.workspaces.push(workspaceId) - 1 : known
      places.byId.set(id, [index, updatedAt])
      changed.push(id)
    }
  }
  const drop = (ids: readonly string[]): void => {
    changed.push(...ids.filter((id) => places?.byId.delete(id)))
  }
  if (event.type === 'snapshot' && event.namingActiveSessionIds !== undefined) {
    if (!event.chatPlaces) {
      return null
    }
    const frame = readFrame(event.chatPlaces, event.conversationNames ?? [])
    if (event.chatPlaces.replace) {
      return frame && frame.places
    }
    frame?.places.byId.forEach(([index, updatedAt], id) =>
      set(id, frame.places.workspaces[index]!, updatedAt)
    )
    drop(frame?.excluded ?? [])
  } else if (event.type === 'status') {
    const { sessionId, workspaceId, updatedAt } = event.session
    // Only naming frames admit a chat, so a late status never brings back a deleted one.
    if (places?.byId.has(sessionId) && workspaceId && Number.isFinite(updatedAt)) {
      set(sessionId, workspaceId, updatedAt)
    }
  } else if (event.type === 'removed' && Array.isArray(event.deletedSessionIds)) {
    drop(event.deletedSessionIds)
  }
  return places
}
