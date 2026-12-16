export type AgentSenderLineageDispatch = {
  id: string
  follow_up_of_dispatch_id: string | null
}

export type AgentSenderLineageFacts<TDispatch extends AgentSenderLineageDispatch, TResource> = {
  dispatches: (ids: readonly string[], recursive: boolean) => Map<string, TDispatch>
  ownedResources: (ids: readonly string[]) => Map<string, TResource>
}

type Node<TDispatch, TResource> = {
  row: TDispatch | undefined
  resource: TResource | undefined
  parent: string | null
}

/** Direct facts belong to Dispatches in the candidate/parent closure, never forward or owner hops. */
export class AgentSenderLineageGraph<TDispatch extends AgentSenderLineageDispatch, TResource> {
  private readonly nodes = new Map<string, Node<TDispatch, TResource>>()

  clear(): void {
    this.nodes.clear()
  }

  invalidate(ids: Iterable<string>, visit: () => void): boolean {
    let changed = false
    for (const id of new Set(ids)) {
      visit()
      if (this.nodes.delete(id)) {
        changed = true
      }
    }
    return changed
  }

  retain(
    roots: Iterable<string>,
    facts: AgentSenderLineageFacts<TDispatch, TResource>,
    visit: () => void
  ): void {
    const seen = new Set<string>()
    const pending = [...roots]
    const needResources: string[] = []
    const cold = this.nodes.size === 0
    let prefetched: Map<string, TDispatch> | null = null

    while (pending.length > 0) {
      const missing: string[] = []
      for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
        if (seen.has(id)) {
          continue
        }
        seen.add(id)
        visit()
        const node = this.nodes.get(id)
        if (node) {
          if (node.parent) {
            visit()
            pending.push(node.parent)
          }
          continue
        }
        if (prefetched !== null) {
          const row = prefetched.get(id)
          const parent =
            row?.follow_up_of_dispatch_id && row.follow_up_of_dispatch_id !== id
              ? row.follow_up_of_dispatch_id
              : null
          this.nodes.set(id, { row, resource: undefined, parent })
          if (row) {
            needResources.push(id)
          }
          if (parent) {
            visit()
            pending.push(parent)
          }
          continue
        }
        missing.push(id)
      }
      if (missing.length === 0) {
        break
      }
      const fetched = facts.dispatches(missing, cold)
      if (cold) {
        prefetched = fetched
      }
      for (const id of missing) {
        const row = fetched.get(id)
        const parent =
          row?.follow_up_of_dispatch_id && row.follow_up_of_dispatch_id !== id
            ? row.follow_up_of_dispatch_id
            : null
        this.nodes.set(id, { row, resource: undefined, parent })
        if (row) {
          needResources.push(id)
        }
        if (parent) {
          visit()
          pending.push(parent)
        }
      }
    }

    if (needResources.length > 0) {
      const owned = facts.ownedResources(needResources)
      for (const id of needResources) {
        const node = this.nodes.get(id)
        if (node) {
          node.resource = owned.get(id)
        }
      }
    }

    for (const id of this.nodes.keys()) {
      if (!seen.has(id)) {
        visit()
        this.nodes.delete(id)
      }
    }
  }

  row(id: string): TDispatch | undefined {
    return this.nodes.get(id)?.row
  }

  resource(id: string): TResource | undefined {
    return this.nodes.get(id)?.resource
  }

  keys(): Iterable<string> {
    return this.nodes.keys()
  }

  sizeForTest() {
    let edges = 0
    for (const node of this.nodes.values()) {
      if (node.parent) {
        edges++
      }
    }
    return { nodes: this.nodes.size, edges, reverseMemberships: 0 }
  }
}
