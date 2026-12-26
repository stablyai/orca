/** Which windows read the layout stream now. A window may subscribe more than once. */
export class WindowLayoutReadiness {
  private readonly openCounts = new Map<string, number>()
  private readonly listeners = new Set<(windowKey: string) => void>()

  constructor(private readonly onFirstOpened: (windowKey: string) => void) {}

  isReady(windowKey: string): boolean {
    return (this.openCounts.get(windowKey) ?? 0) > 0
  }

  onReady(listener: (windowKey: string) => void): () => void {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  noteOpened(windowKey: string): void {
    const previous = this.openCounts.get(windowKey) ?? 0
    this.openCounts.set(windowKey, previous + 1)
    if (previous === 0) {
      this.onFirstOpened(windowKey)
    }
    for (const listener of this.listeners) {
      listener(windowKey)
    }
  }

  noteClosed(windowKey: string): void {
    const next = (this.openCounts.get(windowKey) ?? 0) - 1
    if (next <= 0) {
      this.openCounts.delete(windowKey)
      return
    }
    this.openCounts.set(windowKey, next)
  }
}
