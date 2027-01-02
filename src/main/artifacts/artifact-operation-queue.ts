export class ArtifactOperationQueue {
  private readonly pending = new Map<string, Promise<void>>()

  run<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const next = (this.pending.get(key) ?? Promise.resolve()).then(operation)
    const settled = next.then(
      () => {},
      () => {}
    )
    this.pending.set(key, settled)
    void settled.then(() => {
      if (this.pending.get(key) === settled) {
        this.pending.delete(key)
      }
    })
    return next
  }
}
