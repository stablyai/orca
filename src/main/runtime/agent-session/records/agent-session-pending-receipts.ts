import { drainSerializedPromiseQueue } from '../../../../shared/concurrency/keyed-serialized-operations'

export class AgentSessionPendingReceipts {
  private readonly pending = new Set<Promise<void>>()

  async admit(check: () => Promise<void>): Promise<(work: () => void) => void> {
    let finish!: () => void
    const pending = new Promise<void>((resolve) => {
      finish = resolve
    })
    this.pending.add(pending)
    const complete = () => {
      this.pending.delete(pending)
      finish()
    }
    try {
      await check()
    } catch (error) {
      complete()
      throw error
    }
    return (work) => {
      try {
        work()
      } finally {
        complete()
      }
    }
  }

  async drain(readTail: () => Promise<unknown>): Promise<void> {
    let tail: Promise<unknown>
    do {
      tail = readTail()
      await drainSerializedPromiseQueue(readTail)
      await Promise.all(this.pending)
    } while (this.pending.size > 0 || readTail() !== tail)
  }
}
