import { isAgentSessionConversationName } from './agent-session-conversation-name'
import { agentSessionForkNamingEqual, type AgentSessionForkNaming } from './agent-session-fork-name'
import { AgentSessionMovedToSchema } from '../lifecycle/agent-session-moved-to'
import type {
  AgentSessionConversationName,
  AgentSessionNamingError,
  AgentSessionStatusEvent
} from '../agent-session-wire'

export type AgentSessionConversationNames = ReadonlyMap<string, AgentSessionConversationName>

/** Undefined when the frame carries no error; false when it carries a malformed one. */
function readNamingError(error: unknown): AgentSessionNamingError | undefined | false {
  if (error === undefined) {
    return undefined
  }
  if (
    typeof error !== 'object' ||
    error === null ||
    !('message' in error) ||
    typeof error.message !== 'string' ||
    error.message.length === 0 ||
    error.message.length > 1024 ||
    !('failedAt' in error) ||
    typeof error.failedAt !== 'number' ||
    !Number.isFinite(error.failedAt)
  ) {
    return false
  }
  const messageCode =
    'messageCode' in error && typeof error.messageCode === 'string' ? error.messageCode : undefined
  return {
    message: error.message,
    failedAt: error.failedAt,
    ...(messageCode !== undefined ? { messageCode } : {})
  }
}

function readForkNaming(value: unknown): AgentSessionForkNaming | null | undefined {
  if (value === null) {
    return null
  }
  if (
    typeof value !== 'object' ||
    !('sessionId' in value) ||
    typeof value.sessionId !== 'string' ||
    !value.sessionId
  ) {
    return undefined
  }
  const plainName = 'plainName' in value ? value.plainName : undefined
  return plainName === undefined || plainName === true
    ? { sessionId: value.sessionId, ...(plainName ? { plainName } : {}) }
    : undefined
}

/** A frame's whole naming state, or null when the frame says nothing about naming. A current host
 *  sends `forkedFrom` (object or null) on every frame for a record, which makes the frame
 *  authoritative even while the chat is unnamed; an older host's frame counts only with a name. */
function readNamingNote(value: unknown): AgentSessionConversationName | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  if (!('sessionId' in value) || typeof value.sessionId !== 'string' || !value.sessionId) {
    return null
  }
  const forkedFrom = 'forkedFrom' in value ? readForkNaming(value.forkedFrom) : undefined
  const named = 'conversationName' in value
  if (!named && forkedFrom === undefined) {
    return null
  }
  const rawName = named ? value.conversationName : null
  if (rawName !== null && rawName !== undefined && !isAgentSessionConversationName(rawName)) {
    return null
  }
  const name = isAgentSessionConversationName(rawName) ? rawName : null
  const namingError = readNamingError('namingError' in value ? value.namingError : undefined)
  if (namingError === false) {
    return null
  }
  const agent = 'agent' in value ? value.agent : undefined
  const movedTo =
    'movedTo' in value ? AgentSessionMovedToSchema.safeParse(value.movedTo).data : undefined
  const moveState = 'moveState' in value ? value.moveState : undefined
  const movedFrom = 'movedFrom' in value ? value.movedFrom : undefined
  return {
    sessionId: value.sessionId,
    conversationName: name,
    ...(namingError ? { namingError } : {}),
    ...(typeof agent === 'string' && agent && agent.length <= 64 ? { agent } : {}),
    ...(movedTo ? { movedTo } : {}),
    ...(moveState === 'locked' || moveState === 'moved' ? { moveState } : {}),
    ...(typeof movedFrom === 'string' && movedFrom ? { movedFrom } : {}),
    // Provenance only from a frame that also says whether the chat is a fork.
    ...(forkedFrom !== undefined
      ? {
          forkedFrom,
          ...('conversationNameSource' in value && value.conversationNameSource === 'user'
            ? { conversationNameSource: 'user' as const }
            : {}),
          ...('unused' in value && value.unused === true ? { unused: true as const } : {}),
          ...('noPrompt' in value && value.noPrompt === true ? { noPrompt: true as const } : {})
        }
      : {})
  }
}

function sameNamingNote(
  a: AgentSessionConversationName | undefined,
  b: AgentSessionConversationName
): boolean {
  return (
    a !== undefined &&
    a.conversationName === b.conversationName &&
    a.namingError?.message === b.namingError?.message &&
    a.namingError?.failedAt === b.namingError?.failedAt &&
    a.conversationNameSource === b.conversationNameSource &&
    a.agent === b.agent &&
    a.movedTo?.state === b.movedTo?.state &&
    a.movedTo?.sessionId === b.movedTo?.sessionId &&
    a.moveState === b.moveState &&
    a.movedFrom === b.movedFrom &&
    a.unused === b.unused &&
    a.noPrompt === b.noPrompt &&
    'forkedFrom' in a === 'forkedFrom' in b &&
    agentSessionForkNamingEqual(a.forkedFrom, b.forkedFrom)
  )
}

function forEachChangedNamingNote(
  getPrevious: (sessionId: string) => AgentSessionConversationName | undefined,
  event: AgentSessionStatusEvent,
  onChange: (note: AgentSessionConversationName) => void
): void {
  const sessions =
    event.type === 'snapshot' ? event.sessions : event.type === 'status' ? [event.session] : []
  const notes =
    event.type === 'snapshot' && Array.isArray(event.conversationNames)
      ? event.conversationNames
      : []
  const visit = (frame: unknown): void => {
    const read = readNamingNote(frame)
    if (!read) {
      return
    }
    const previous = getPrevious(read.sessionId)
    // Keep the last reported agent when an older note omits it.
    const note =
      read.agent === undefined && previous?.agent ? { ...read, agent: previous.agent } : read
    if (!sameNamingNote(previous, note)) {
      onChange(note)
    }
  }
  for (const frame of sessions) {
    visit(frame)
  }
  for (const frame of notes) {
    visit(frame)
  }
}

/** In-place update for live status feeds holding tens of thousands of historical names: mutates only
 *  changed entries so a single rename never clones the whole Map. Returns the changed entries. */
export function applyAgentSessionConversationNames(
  names: Map<string, AgentSessionConversationName>,
  event: AgentSessionStatusEvent
): AgentSessionConversationName[] {
  const changed: AgentSessionConversationName[] = []
  forEachChangedNamingNote(
    (sessionId) => names.get(sessionId),
    event,
    (note) => {
      names.set(note.sessionId, note)
      changed.push(note)
    }
  )
  return changed
}

/** Stream order is title order; metadata never asserts a turn or live observation. Each frame
 *  replaces its chat's entry whole, so an older host's frame leaves no stale fork mark behind. */
export function foldAgentSessionConversationNames(
  names: AgentSessionConversationNames,
  event: AgentSessionStatusEvent
): AgentSessionConversationNames {
  let next: Map<string, AgentSessionConversationName> | undefined
  forEachChangedNamingNote(
    (sessionId) => (next ?? names).get(sessionId),
    event,
    (note) => {
      next ??= new Map(names)
      next.set(note.sessionId, note)
    }
  )
  return next ?? names
}
