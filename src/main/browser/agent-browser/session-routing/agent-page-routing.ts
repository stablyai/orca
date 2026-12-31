import { personPickWaits, type PersonPick } from './person-pick-hold'

/** Which page the agent's pageless commands go to, and the person's picks waiting to replace it. */
export class AgentPageRouting {
  // Routes hold page IDs, so a page freed while hidden stays the target and restores on use.
  private readonly routedPagePerWorktree = new Map<string, string>()
  private globalPageId: string | null = null
  // A person's tab pick waiting for the agent's tab to go idle; the undefined key is the global target.
  private readonly heldPersonSelections = new Map<string | undefined, string>()
  private readonly personPicks = new Map<string, PersonPick>()
  private readonly referencesByPage = new Map<
    string,
    { routes: Set<string>; held: Set<string | undefined> }
  >()

  constructor(private readonly isAgentUsingPage: (browserPageId: string) => boolean) {}

  /** One key's own route, without falling back from a worktree to the global one. */
  routedPage(key: string | undefined): string | null {
    return key === undefined ? this.globalPageId : (this.routedPagePerWorktree.get(key) ?? null)
  }

  /** The page a worktree's pageless commands reach now. */
  effectivePage(worktreeId?: string): string | null {
    return (
      (worktreeId ? this.routedPagePerWorktree.get(worktreeId) : undefined) ?? this.globalPageId
    )
  }

  /** Page-less commands route to this page now, or will once a person's held pick applies; never picks a fallback. */
  isRoutedPage(browserPageId: string): boolean {
    return (
      this.globalPageId === browserPageId ||
      [...this.routedPagePerWorktree.values(), ...this.heldPersonSelections.values()].includes(
        browserPageId
      )
    )
  }

  pointAgentAt(browserPageId: string, worktreeId?: string): void {
    for (const key of routingKeys(worktreeId)) {
      this.route(key, browserPageId)
    }
  }

  // A person's pick never pulls an agent off the tab it is driving; it applies once that tab goes idle.
  selectForPerson(browserPageId: string, worktreeId?: string): void {
    if (worktreeId) {
      this.personPicks.set(worktreeId, { pageId: browserPageId, at: Date.now() })
    }
    for (const key of routingKeys(worktreeId)) {
      if (personPickWaits(this.routedPage(key), browserPageId, this.isAgentUsingPage)) {
        this.hold(key, browserPageId)
      } else {
        this.route(key, browserPageId)
        this.hold(key, null)
      }
    }
  }

  personPick(worktreeId: string): PersonPick | undefined {
    return this.personPicks.get(worktreeId)
  }

  applyHeldPersonSelections(worktreeId?: string): void {
    for (const key of routingKeys(worktreeId)) {
      const held = this.heldPersonSelections.get(key)
      if (
        held === undefined ||
        personPickWaits(this.routedPage(key), held, this.isAgentUsingPage)
      ) {
        continue
      }
      this.hold(key, null)
      this.route(key, held)
    }
  }

  route(key: string | undefined, pageId: string | null): void {
    if (key === undefined) {
      this.globalPageId = pageId
      return
    }
    const previous = this.routedPagePerWorktree.get(key)
    if (previous === pageId || (previous === undefined && pageId === null)) {
      return
    }
    if (previous !== undefined) {
      const references = this.referencesByPage.get(previous)
      references?.routes.delete(key)
      this.pruneReferences(previous)
    }
    if (pageId === null) {
      this.routedPagePerWorktree.delete(key)
    } else {
      this.routedPagePerWorktree.set(key, pageId)
      this.referencesTo(pageId).routes.add(key)
    }
  }

  /** Moves every route at one page to another; true when the agent's route moved. */
  retarget(fromPageId: string, toPageId: string | null): boolean {
    const references = this.referencesByPage.get(fromPageId)
    const moved = this.globalPageId === fromPageId || (references?.routes.size ?? 0) > 0
    if (fromPageId === toPageId) {
      return moved
    }
    if (this.globalPageId === fromPageId) {
      this.route(undefined, toPageId)
    }
    if (references) {
      for (const key of references.routes) {
        this.route(key, toPageId)
      }
      for (const key of references.held) {
        this.hold(key, toPageId)
      }
    }
    return moved
  }

  private hold(key: string | undefined, pageId: string | null): void {
    const previous = this.heldPersonSelections.get(key)
    if (previous === pageId || (previous === undefined && pageId === null)) {
      return
    }
    if (previous !== undefined) {
      const references = this.referencesByPage.get(previous)
      references?.held.delete(key)
      this.pruneReferences(previous)
    }
    if (pageId === null) {
      this.heldPersonSelections.delete(key)
    } else {
      this.heldPersonSelections.set(key, pageId)
      this.referencesTo(pageId).held.add(key)
    }
  }

  private referencesTo(pageId: string): {
    routes: Set<string>
    held: Set<string | undefined>
  } {
    let references = this.referencesByPage.get(pageId)
    if (!references) {
      references = { routes: new Set(), held: new Set() }
      this.referencesByPage.set(pageId, references)
    }
    return references
  }

  private pruneReferences(pageId: string): void {
    const references = this.referencesByPage.get(pageId)
    if (references && references.routes.size === 0 && references.held.size === 0) {
      this.referencesByPage.delete(pageId)
    }
  }
}

function routingKeys(worktreeId: string | undefined): (string | undefined)[] {
  return worktreeId ? [undefined, worktreeId] : [undefined]
}
