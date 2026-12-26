// Each waiting send holds one of the instance's request slots, so one host's line must stay short.
// Ordinary hosts do send a hundred or so at once, spread over the instances, and those must fit.
export const MAX_WAITING_PER_HOST = 40

export class HostTurnsFull extends Error {
  override readonly name = 'HostTurnsFull'
}

// Runs one operation per host at a time. A host's sends serialize on its database lock anyway;
// taking turns here keeps the ones that would only wait from each holding a pooled connection.
export class HostTurns {
  private readonly tails = new Map<string, Promise<void>>()
  private readonly waiting = new Map<string, number>()

  async run<T>(host: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(host)
    const waiting = this.waiting.get(host) ?? 0
    if (previous && waiting >= MAX_WAITING_PER_HOST) throw new HostTurnsFull()
    let release = (): void => undefined
    const turn = new Promise<void>((resolve) => (release = resolve))
    this.tails.set(host, turn)
    try {
      if (previous) {
        this.waiting.set(host, waiting + 1)
        await previous
        this.leaveLine(host)
      }
      return await operation()
    } finally {
      release()
      if (this.tails.get(host) === turn) {
        this.tails.delete(host)
      }
    }
  }

  private leaveLine(host: string): void {
    const left = (this.waiting.get(host) ?? 1) - 1
    if (left > 0) this.waiting.set(host, left)
    else this.waiting.delete(host)
  }

  get activeHosts(): number {
    return this.tails.size
  }
}
