/** Subscribers to one kind of event; one that throws never starves the rest. */
export class ListenerSet<T> {
  private readonly listeners = new Set<(value: T) => void>()

  constructor(private readonly name: string) {}

  get size(): number {
    return this.listeners.size
  }

  subscribe(listener: (value: T) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  emit(value: T): void {
    for (const listener of this.listeners) {
      try {
        listener(value)
      } catch (err) {
        console.error(`[agent-hooks] ${this.name} listener threw`, err)
      }
    }
  }

  clear(): void {
    this.listeners.clear()
  }
}
