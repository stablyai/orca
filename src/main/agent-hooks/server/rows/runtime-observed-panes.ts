/** Panes this runtime heard from. Hydrated work is UI continuity, not current-runtime liveness evidence. */
export class RuntimeObservedPanes {
  private readonly paneKeySet = new Set<string>()

  observe(paneKey: string): void {
    this.paneKeySet.add(paneKey)
  }

  has(paneKey: string): boolean {
    return this.paneKeySet.has(paneKey)
  }

  /** Answers whether the pane was observed. */
  forget(paneKey: string): boolean {
    return this.paneKeySet.delete(paneKey)
  }

  move(from: string, toPaneKey: string): void {
    if (this.paneKeySet.delete(from)) {
      this.paneKeySet.add(toPaneKey)
    }
  }

  paneKeys(): Iterable<string> {
    return this.paneKeySet
  }

  clear(): void {
    this.paneKeySet.clear()
  }
}
