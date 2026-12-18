type InventoryRequest = {
  sequence: number
  requested?: ReadonlySet<string>
  superseded: Set<string>
  transportEpoch: number
  owners: Map<string, string | undefined>
  replacements: Map<string, string | undefined>
  retirements: Map<string, Set<string | undefined>>
}

function mergeRows<T>(request: InventoryRequest, current: Map<string, T>, rows: Map<string, T>) {
  const copy = (id: string, from: Map<string, T>, to: Map<string, T>) => {
    if (from.has(id)) {
      to.set(id, from.get(id)!)
    } else {
      to.delete(id)
    }
  }
  if (!request.requested) {
    for (const id of request.superseded) {
      copy(id, current, rows)
    }
    return rows
  }
  for (const id of request.requested) {
    if (!request.superseded.has(id)) {
      copy(id, rows, current)
    }
  }
  return current
}

export class DaemonPtyInventoryObservation {
  private sessions = new Map<string, string | undefined>()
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
    return this.sessions.has(id)
  }

  currentIncarnation(id: string): string | undefined {
    return this.activeIds.has(id)
      ? this.incarnations.get(id)
      : (this.sessions.get(id) ?? this.incarnations.get(id))
  }

  hasUnversionedAttachment(id: string): boolean {
    return this.activeIds.has(id) && !this.incarnations.has(id) && !this.sessions.get(id)
  }

  verifiedIncarnation(id: string): string | undefined {
    const listed = this.sessions.get(id)
    if (!this.activeIds.has(id)) {
      return listed
    }
    const active = this.incarnations.get(id)
    return !this.sessions.has(id) || listed === active ? active : undefined
  }

  hasProvenWslPty(id: string, expectedIncarnationId?: string): boolean {
    const incarnation = this.wslIncarnations.get(id)
    return (
      incarnation !== undefined &&
      (expectedIncarnationId === undefined || expectedIncarnationId === incarnation) &&
      (this.incarnations.get(id) ?? this.sessions.get(id)) === incarnation
    )
  }

  begin(): InventoryRequest {
    return this.track([...this.activeIds])
  }

  beginTargeted(requested: ReadonlySet<string>): InventoryRequest {
    return this.track(
      [...requested].filter((id) => this.activeIds.has(id)),
      requested
    )
  }

  private track(ids: string[], requested?: ReadonlySet<string>): InventoryRequest {
    const request: InventoryRequest = {
      sequence: ++this.sequence,
      transportEpoch: this.transportEpoch,
      requested,
      superseded: new Set(),
      owners: new Map(ids.map((id) => [id, this.incarnations.get(id)])),
      replacements: new Map(),
      retirements: new Map()
    }
    this.pending.add(request)
    return request
  }

  end(request: InventoryRequest): void {
    this.pending.delete(request)
  }

  reset(): void {
    this.sessions.clear()
    this.wslIncarnations.clear()
    this.transportEpoch += 1
  }

  spawned(id: string, incarnation: string | undefined, wslDistro: string | null | undefined): void {
    this.sessions.delete(id)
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
    const listed = this.sessions.get(id)
    if (incarnation === undefined || listed === undefined || listed === incarnation) {
      this.sessions.delete(id)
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
        !request.superseded.has(id) &&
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
      this.wslIncarnations = mergeRows(request, this.wslIncarnations, wslIncarnations)
    }
    this.sessions = mergeRows(request, this.sessions, sessions)
    if (!request.requested) {
      this.committedSequence = request.sequence
      return
    }
    // An older full listing can still refresh every other PTY.
    for (const pending of this.pending) {
      if (pending.sequence < request.sequence) {
        for (const id of request.requested) {
          pending.superseded.add(id)
        }
      }
    }
  }
}
