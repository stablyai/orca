import type { SessionInfo } from '../../protocol/daemon-session-info'

export type ConnectedSessionObservation = {
  sessions: Promise<SessionInfo[]>
  isActive: () => boolean
  isCurrent: (session: SessionInfo) => boolean
  dispose: () => void
}

type InventoryRequest = {
  sequence: number
  transportEpoch: number
  owners: Map<string, string | undefined>
  replacements: Map<string, string | undefined>
  retirements: Map<string, Set<string | undefined>>
}

export class DaemonPtyInventoryObservation {
  private sessions: Map<string, string | undefined> | null = null
  private wslIncarnations = new Map<string, string>()
  private sequence = 0
  private committedSequence = 0
  private transportEpoch = 0
  private pending = new Set<InventoryRequest>()

  constructor(
    private readonly activeIds: Set<string>,
    private readonly incarnations: ReadonlyMap<string, string>
  ) {}

  has(id: string): boolean {
    return this.sessions?.has(id) ?? false
  }

  currentIncarnation(id: string): string | undefined {
    return this.activeIds.has(id)
      ? this.incarnations.get(id)
      : (this.sessions?.get(id) ?? this.incarnations.get(id))
  }

  hasProvenWslPty(id: string, expectedIncarnationId?: string): boolean {
    const incarnation = this.wslIncarnations.get(id)
    return (
      incarnation !== undefined &&
      (expectedIncarnationId === undefined || expectedIncarnationId === incarnation) &&
      (this.incarnations.get(id) ?? this.sessions?.get(id)) === incarnation
    )
  }

  begin(): InventoryRequest {
    return this.beginPending(
      new Map([...this.activeIds].map((id) => [id, this.incarnations.get(id)]))
    )
  }

  beginReadObservation(): InventoryRequest {
    return this.beginPending(new Map())
  }

  private beginPending(owners: Map<string, string | undefined>): InventoryRequest {
    const request: InventoryRequest = {
      sequence: ++this.sequence,
      transportEpoch: this.transportEpoch,
      owners,
      replacements: new Map(),
      retirements: new Map()
    }
    this.pending.add(request)
    return request
  }

  end(request: InventoryRequest): void {
    this.pending.delete(request)
  }

  isActiveObservation(request: InventoryRequest): boolean {
    return (
      this.pending.has(request) &&
      request.transportEpoch === this.transportEpoch &&
      request.sequence > this.committedSequence
    )
  }

  isCurrentObservation(
    request: InventoryRequest,
    id: string,
    incarnation: string | undefined
  ): boolean {
    if (!this.isActiveObservation(request)) {
      return false
    }
    const current = this.currentIncarnation(id)
    if (current !== undefined && incarnation !== undefined && current !== incarnation) {
      return false
    }
    const retired = request.retirements.get(id)
    return (
      !(
        retired &&
        (incarnation === undefined || retired.has(undefined) || retired.has(incarnation))
      ) &&
      !(
        request.replacements.has(id) &&
        (incarnation === undefined || request.replacements.get(id) !== incarnation)
      )
    )
  }

  reset(): void {
    this.sessions = null
    this.wslIncarnations.clear()
    this.transportEpoch += 1
  }

  spawned(id: string, incarnation: string | undefined, wslDistro: string | null | undefined): void {
    this.sessions?.delete(id)
    if (incarnation && wslDistro?.trim()) {
      this.wslIncarnations.set(id, incarnation)
    } else if (wslDistro !== undefined || this.wslIncarnations.get(id) !== incarnation) {
      this.wslIncarnations.delete(id)
    }
    for (const request of this.pending) {
      request.replacements.set(id, incarnation)
    }
  }

  retire(id: string, incarnation: string | undefined): boolean {
    const current = this.currentIncarnation(id)
    if (current !== undefined && current !== incarnation) {
      return false
    }
    const listed = this.sessions?.get(id)
    if (incarnation === undefined || listed === undefined || listed === incarnation) {
      this.sessions?.delete(id)
    }
    this.wslIncarnations.delete(id)
    for (const request of this.pending) {
      const retired = request.retirements.get(id) ?? new Set()
      retired.add(incarnation)
      request.retirements.set(id, retired)
      if (incarnation === undefined || request.replacements.get(id) === incarnation) {
        request.replacements.delete(id)
      }
    }
    return true
  }

  commit(
    request: InventoryRequest,
    alive: ReadonlyMap<string, string | undefined>,
    wslIncarnations?: Map<string, string>
  ): void {
    if (
      request.transportEpoch !== this.transportEpoch ||
      request.sequence <= this.committedSequence
    ) {
      return
    }
    const sessions = new Map(alive)
    for (const [id, incarnation] of sessions) {
      const retired = request.retirements.get(id)
      if (
        (retired &&
          (incarnation === undefined || retired.has(undefined) || retired.has(incarnation))) ||
        (request.replacements.has(id) &&
          (incarnation === undefined || request.replacements.get(id) !== incarnation))
      ) {
        sessions.delete(id)
      }
    }
    for (const [id, incarnation] of request.owners) {
      if (
        !alive.has(id) &&
        !request.retirements.has(id) &&
        !request.replacements.has(id) &&
        this.incarnations.get(id) === incarnation
      ) {
        this.activeIds.delete(id)
      }
    }
    if (wslIncarnations) {
      for (const [id, incarnation] of wslIncarnations) {
        if (sessions.get(id) !== incarnation) {
          wslIncarnations.delete(id)
        }
      }
      // A spawn that completed while the listing was in flight can be newer than its row.
      for (const [id, incarnation] of request.replacements) {
        if (
          incarnation &&
          alive.get(id) !== incarnation &&
          this.wslIncarnations.get(id) === incarnation
        ) {
          wslIncarnations.set(id, incarnation)
        }
      }
      this.wslIncarnations = wslIncarnations
    }
    this.sessions = sessions
    this.committedSequence = request.sequence
  }
}
