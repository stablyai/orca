/** Numbers each process a PTY id runs, so work begun for one never lands on its replacement. */
export class PtyLifecycleGenerations {
  private readonly generations = new Map<string, number>()
  private next = 1
  private readonly cancellations = new Map<string, AbortController>()

  /** The generation already numbered, without starting one. */
  peek(ptyId: string): number | undefined {
    return this.generations.get(ptyId)
  }

  of(ptyId: string): number {
    const existing = this.generations.get(ptyId)
    if (existing !== undefined) {
      return existing
    }
    const generation = this.next++
    this.generations.set(ptyId, generation)
    return generation
  }

  isCurrent(ptyId: string, generation: number): boolean {
    return this.generations.get(ptyId) === generation
  }

  signal(ptyId: string): AbortSignal {
    let controller = this.cancellations.get(ptyId)
    if (!controller) {
      controller = new AbortController()
      this.cancellations.set(ptyId, controller)
    }
    return controller.signal
  }

  advance(ptyId: string): void {
    this.generations.set(ptyId, this.next++)
  }

  /** Aborts the work waiting on the generation just ended. */
  abortEnded(ptyId: string): void {
    const cancellation = this.cancellations.get(ptyId)
    this.cancellations.delete(ptyId)
    cancellation?.abort()
  }

  forget(ptyId: string): void {
    this.generations.delete(ptyId)
  }
}
