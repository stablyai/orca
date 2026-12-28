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

export type StructuredAgentSessionChatPlacesFold = {
  places: StructuredAgentSessionChatPlaces | null
  /** The host's new list until its last part, so a cut leaves `places` whole. A part's workspace is
   *  current, but its time can be older than a status sent before it, which `ages` keeps. */
  opening: { places: StructuredAgentSessionChatPlaces; ages: Map<string, number> } | null
}

/** Sets another `places` when the whole host changed, null when it sends none.
 *  `changed` collects chats that arrived, left or moved. */
export function applyStructuredAgentSessionChatPlaces(
  fold: StructuredAgentSessionChatPlacesFold,
  event: AgentSessionStatusEvent,
  changed: string[]
): void {
  const eachTable = (apply: (table: StructuredAgentSessionChatPlaces, moved: string[]) => void) => {
    for (const table of [fold.places, fold.opening?.places]) {
      if (table) {
        apply(table, table === fold.places ? changed : [])
      }
    }
  }
  if (event.type === 'snapshot' && event.namingActiveSessionIds !== undefined) {
    const { chatPlaces } = event
    const { replace, last } = chatPlaces ?? {}
    const marked = [replace, last].every((mark) => mark === undefined || mark === true)
    const frame = chatPlaces && marked && readFrame(chatPlaces, event.conversationNames ?? [])
    if (!frame) {
      if (!chatPlaces || replace === true || fold.opening) {
        fold.places = fold.opening = null
      }
      return
    }
    if (replace) {
      fold.opening = { places: frame.places, ages: new Map() }
    }
    if (!replace || !last) {
      const ages = fold.opening?.ages
      eachTable((table, moved) => {
        for (const [id, { workspace, updatedAt }] of frame.places.byId) {
          if (put(table, id, workspace.id, Math.max(updatedAt, ages?.get(id) ?? updatedAt))) {
            moved.push(id)
          }
        }
        moved.push(...frame.excluded.filter((id) => drop(table, id)))
      })
    }
    if (last && fold.opening) {
      fold.places = fold.opening.places
      fold.opening = null
    }
  } else if (event.type === 'status') {
    const { sessionId, workspaceId, updatedAt } = event.session
    if (typeof workspaceId === 'string' && workspaceId && Number.isFinite(updatedAt)) {
      // Only naming frames admit a chat, so a late status never brings back a deleted one.
      eachTable((table, moved) => {
        if (table.byId.has(sessionId) && put(table, sessionId, workspaceId, updatedAt)) {
          moved.push(sessionId)
        }
      })
      fold.opening?.ages.set(sessionId, updatedAt)
    }
  } else if (event.type === 'removed' && Array.isArray(event.deletedSessionIds)) {
    const deleted = new Set(event.deletedSessionIds)
    eachTable((table, moved) =>
      moved.push(...event.sessionIds.filter((id) => deleted.has(id) && drop(table, id)))
    )
  }
}
