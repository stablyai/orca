// Runs one operation per host at a time. A host's sends serialize on its database lock anyway;
// taking turns here keeps the ones that would only wait from each holding a pooled connection.
export class HostTurns {
  private readonly tails = new Map<string, Promise<void>>()

  async run<T>(host: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(host)
    let release = (): void => undefined
    const turn = new Promise<void>((resolve) => (release = resolve))
    this.tails.set(host, turn)
    try {
      await previous
      return await operation()
    } finally {
      release()
      if (this.tails.get(host) === turn) {
        this.tails.delete(host)
      }
    }
  }

  get activeHosts(): number {
    return this.tails.size
  }
}
