const MAX_READS = 4
const MAX_PER_SENDER = 2
const MAX_WAITING = 24
const MAX_WAITING_PER_SENDER = 4

type WaitingRead = {
  senderId: number
  start: () => void
  cancel: () => void
}

export class CnbTaskRequests {
  private readonly active = new Map<string, { senderId: number; controller: AbortController }>()
  private readonly waiting = new Map<string, WaitingRead>()

  cancel(senderId: number, requestId: unknown): void {
    if (typeof requestId !== 'string') {
      return
    }
    const key = `${senderId}:${requestId}`
    this.active.get(key)?.controller.abort()
    this.waiting.get(key)?.cancel()
  }

  private available(senderId: number): boolean {
    return (
      this.active.size < MAX_READS &&
      [...this.active.values()].filter((read) => read.senderId === senderId).length < MAX_PER_SENDER
    )
  }

  private release(key: string): void {
    this.active.delete(key)
    // Skip a saturated window without changing the order of other waiting reads.
    for (const read of this.waiting.values()) {
      if (this.available(read.senderId)) {
        read.start()
        break
      }
    }
  }

  async run<T>(
    senderId: number,
    requestId: unknown,
    read: (signal: AbortSignal) => Promise<T>
  ): Promise<T | null> {
    if (typeof requestId !== 'string' || !requestId || requestId.length > 64) {
      throw new Error('Invalid CNB request ID')
    }
    const key = `${senderId}:${requestId}`
    if (this.active.has(key) || this.waiting.has(key)) {
      throw new Error('Duplicate CNB request ID')
    }
    const controller = new AbortController()
    const reserve = (): void => {
      this.active.set(key, { senderId, controller })
    }
    if (this.available(senderId)) {
      reserve()
    } else {
      if (
        this.waiting.size >= MAX_WAITING ||
        [...this.waiting.values()].filter((entry) => entry.senderId === senderId).length >=
          MAX_WAITING_PER_SENDER
      ) {
        return null
      }
      await new Promise<void>((resolve, reject) => {
        this.waiting.set(key, {
          senderId,
          start: () => {
            this.waiting.delete(key)
            reserve()
            resolve()
          },
          cancel: () => {
            this.waiting.delete(key)
            reject(new Error('CNB request cancelled'))
          }
        })
      })
    }
    try {
      controller.signal.throwIfAborted()
      return await read(controller.signal)
    } finally {
      // A stopped subprocess still counts until termination.
      this.release(key)
    }
  }
}
