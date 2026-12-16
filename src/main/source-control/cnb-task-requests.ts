const MAX_CNB_READS = 4

export class CnbTaskRequests {
  private readonly active = new Map<string, AbortController>()

  cancel(senderId: number, requestId: unknown): void {
    if (typeof requestId === 'string') {
      this.active.get(`${senderId}:${requestId}`)?.abort()
    }
  }

  async run<T>(
    senderId: number,
    requestId: unknown,
    read: (signal: AbortSignal) => Promise<T>
  ): Promise<T> {
    if (typeof requestId !== 'string' || !requestId || requestId.length > 64) {
      throw new Error('Invalid CNB request ID')
    }
    const key = `${senderId}:${requestId}`
    if (this.active.size >= MAX_CNB_READS || this.active.has(key)) {
      throw new Error('CNB task requests busy')
    }
    const controller = new AbortController()
    this.active.set(key, controller)
    try {
      return await read(controller.signal)
    } finally {
      // Keep cancelled reads in the budget until the process finishes stopping.
      this.active.delete(key)
    }
  }
}
