import type {
  AgentSessionChatPlaces,
  AgentSessionConversationName,
  AgentSessionStatusEvent
} from '../agent-session-wire'

export type AgentSessionChatPlace = Readonly<{
  workspaceIndex: number
  updatedAt: number
}>

type MutableChatPlace = {
  workspaceIndex: number
  updatedAt: number
}

export type AgentSessionChatPlacesSnapshot = Readonly<{
  supported: boolean
  workspaces: readonly string[]
  places: ReadonlyMap<string, AgentSessionChatPlace>
}>

function isValidChatPlacesFrame(
  rawNotes: unknown,
  rawPlaces: unknown
): rawPlaces is AgentSessionChatPlaces {
  if (typeof rawPlaces !== 'object' || rawPlaces === null) {
    return false
  }
  const rawWorkspaces = 'workspaces' in rawPlaces ? rawPlaces.workspaces : undefined
  const rawPositions = 'positions' in rawPlaces ? rawPlaces.positions : undefined
  const rawReplace = 'replace' in rawPlaces ? rawPlaces.replace : undefined
  if (!Array.isArray(rawWorkspaces) || !Array.isArray(rawPositions)) {
    return false
  }
  if (rawReplace !== undefined && rawReplace !== true) {
    return false
  }
  if (rawNotes !== undefined && !Array.isArray(rawNotes)) {
    return false
  }
  const notes = rawNotes ?? []
  if (rawPositions.length !== notes.length) {
    return false
  }
  for (let i = 0; i < rawWorkspaces.length; i += 1) {
    const workspaceId: unknown = rawWorkspaces[i]
    if (typeof workspaceId !== 'string' || workspaceId.length === 0) {
      return false
    }
  }
  for (let i = 0; i < notes.length; i += 1) {
    const note: unknown = notes[i]
    if (
      typeof note !== 'object' ||
      note === null ||
      !('sessionId' in note) ||
      typeof note.sessionId !== 'string' ||
      note.sessionId.length === 0
    ) {
      return false
    }
    const pos: unknown = rawPositions[i]
    if (pos === null) {
      continue
    }
    if (!Array.isArray(pos) || pos.length !== 2) {
      return false
    }
    const wsIndex: unknown = pos[0]
    const updatedAt: unknown = pos[1]
    if (
      typeof wsIndex !== 'number' ||
      !Number.isInteger(wsIndex) ||
      wsIndex < 0 ||
      wsIndex >= rawWorkspaces.length ||
      typeof updatedAt !== 'number' ||
      !Number.isFinite(updatedAt)
    ) {
      return false
    }
  }
  return true
}

/** Per-feed interned saved-chat places: stores a numeric workspace index and timestamp per chat. */
export class AgentSessionChatPlacesState {
  private supported = false
  private readonly workspaces: string[] = []
  private readonly workspaceIndices = new Map<string, number>()
  private readonly places = new Map<string, MutableChatPlace>()
  private readonly rejected = new Set<string>()
  private snapshot: AgentSessionChatPlacesSnapshot

  constructor() {
    this.snapshot = {
      supported: false,
      workspaces: this.workspaces,
      places: this.places
    }
  }

  getSnapshot(): AgentSessionChatPlacesSnapshot {
    return this.snapshot
  }

  private setSupported(next: boolean): void {
    if (this.supported !== next) {
      this.supported = next
      this.snapshot = {
        supported: next,
        workspaces: this.workspaces,
        places: this.places
      }
    }
  }

  private intern(workspaceId: string): number {
    const existing = this.workspaceIndices.get(workspaceId)
    if (existing !== undefined) {
      return existing
    }
    const index = this.workspaces.length
    this.workspaces.push(workspaceId)
    this.workspaceIndices.set(workspaceId, index)
    return index
  }

  private clearEntries(): boolean {
    const hadData = this.supported || this.places.size > 0 || this.workspaces.length > 0
    this.places.clear()
    this.workspaces.length = 0
    this.workspaceIndices.clear()
    this.rejected.clear()
    this.setSupported(false)
    return hadData
  }

  discard(): boolean {
    return this.clearEntries()
  }

  applyEvent(
    event: AgentSessionStatusEvent,
    options: {
      firstNamingForSubscription: boolean
      allowPlaces: boolean
      onChangedId: (sessionId: string) => void
    }
  ): { wholeHost: boolean } {
    if (event.type === 'snapshot') {
      return this.applyNamingSnapshot(event, options)
    }
    if (event.type === 'status') {
      this.applyStatus(event.session, options.onChangedId)
    } else if (event.type === 'removed') {
      this.applyRemoved(event.sessionIds, event.deletedSessionIds, options.onChangedId)
    }
    return { wholeHost: false }
  }

  private applyNamingSnapshot(
    event: Extract<AgentSessionStatusEvent, { type: 'snapshot' }>,
    options: {
      firstNamingForSubscription: boolean
      allowPlaces: boolean
      onChangedId: (sessionId: string) => void
    }
  ): { wholeHost: boolean } {
    if (event.namingActiveSessionIds === undefined) {
      return { wholeHost: false }
    }
    if (!options.allowPlaces || event.chatPlaces === undefined) {
      return {
        wholeHost: options.firstNamingForSubscription ? this.clearEntries() : false
      }
    }
    if (!isValidChatPlacesFrame(event.conversationNames, event.chatPlaces)) {
      return {
        wholeHost: options.firstNamingForSubscription ? this.clearEntries() : false
      }
    }
    const notes: readonly AgentSessionConversationName[] = event.conversationNames ?? []
    const { workspaces, positions, replace } = event.chatPlaces
    if (replace === true || options.firstNamingForSubscription) {
      this.places.clear()
      this.workspaces.length = 0
      this.workspaceIndices.clear()
      this.rejected.clear()
      const frameToFeed = workspaces.map((workspaceId) => this.intern(workspaceId))
      for (let i = 0; i < notes.length; i += 1) {
        const sessionId = notes[i]!.sessionId
        const pos = positions[i]!
        if (pos === null) {
          this.places.delete(sessionId)
          this.rejected.add(sessionId)
        } else {
          this.rejected.delete(sessionId)
          this.places.set(sessionId, {
            workspaceIndex: frameToFeed[pos[0]]!,
            updatedAt: pos[1]
          })
        }
      }
      this.setSupported(true)
      return { wholeHost: true }
    }
    if (!this.supported) {
      return { wholeHost: false }
    }
    for (let i = 0; i < notes.length; i += 1) {
      const sessionId = notes[i]!.sessionId
      const pos = positions[i]!
      if (pos === null) {
        this.rejected.add(sessionId)
        if (this.places.delete(sessionId)) {
          options.onChangedId(sessionId)
        }
        continue
      }
      this.rejected.delete(sessionId)
      this.upsertPlace(sessionId, workspaces[pos[0]]!, pos[1], options.onChangedId)
    }
    return { wholeHost: false }
  }

  private upsertPlace(
    sessionId: string,
    workspaceId: string,
    updatedAt: number,
    onChangedId: (sessionId: string) => void
  ): void {
    const workspaceIndex = this.intern(workspaceId)
    const existing = this.places.get(sessionId)
    if (!existing) {
      this.places.set(sessionId, { workspaceIndex, updatedAt })
      onChangedId(sessionId)
    } else if (existing.workspaceIndex !== workspaceIndex) {
      existing.workspaceIndex = workspaceIndex
      existing.updatedAt = updatedAt
      onChangedId(sessionId)
    } else {
      existing.updatedAt = updatedAt
    }
  }

  private applyStatus(
    session: Extract<AgentSessionStatusEvent, { type: 'status' }>['session'],
    onChangedId: (sessionId: string) => void
  ): void {
    if (
      !this.supported ||
      typeof session?.sessionId !== 'string' ||
      session.sessionId.length === 0 ||
      typeof session.workspaceId !== 'string' ||
      session.workspaceId.length === 0 ||
      typeof session.updatedAt !== 'number' ||
      !Number.isFinite(session.updatedAt) ||
      this.rejected.has(session.sessionId)
    ) {
      return
    }
    if (this.places.has(session.sessionId) || session.status !== null) {
      this.upsertPlace(session.sessionId, session.workspaceId, session.updatedAt, onChangedId)
    }
  }

  private applyRemoved(
    sessionIds: readonly string[] | undefined,
    deletedSessionIds: readonly string[] | undefined,
    onChangedId: (sessionId: string) => void
  ): void {
    if (!this.supported || !Array.isArray(deletedSessionIds)) {
      return
    }
    const emitted = Array.isArray(sessionIds) ? new Set(sessionIds) : null
    if (!emitted || emitted.size === 0) {
      return
    }
    for (const sessionId of deletedSessionIds) {
      if (typeof sessionId !== 'string' || sessionId.length === 0 || !emitted.has(sessionId)) {
        continue
      }
      this.rejected.add(sessionId)
      if (this.places.delete(sessionId)) {
        onChangedId(sessionId)
      }
    }
  }
}
