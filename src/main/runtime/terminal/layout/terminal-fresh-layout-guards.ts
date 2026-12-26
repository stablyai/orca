export class TerminalFreshLayoutGuards {
  private readonly holders = new Map<string, { count: number }>()

  acquire(ptyId: string): () => void {
    const entry = this.holders.get(ptyId) ?? { count: 0 }
    entry.count += 1
    this.holders.set(ptyId, entry)
    let released = false
    return () => {
      if (released) {
        return
      }
      released = true
      if (this.holders.get(ptyId) !== entry) {
        return
      }
      entry.count -= 1
      if (entry.count === 0) {
        this.holders.delete(ptyId)
      }
    }
  }

  has(ptyId: string): boolean {
    return this.holders.has(ptyId)
  }

  clear(ptyId: string): void {
    this.holders.delete(ptyId)
  }
}
