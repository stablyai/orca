/** Each native request owns its hold; obsolete cancellation cannot admit another request's writes. */
export class ProfileSessionWriteBarrier {
  private readonly holds = new Set<string>()
  private readonly writes = new Set<Promise<unknown>>()

  run<T>(operation: () => Promise<T>): Promise<T> {
    if (this.holds.size > 0) {
      return Promise.reject(new Error('profile_session_writes_held'))
    }
    const write = operation()
    this.writes.add(write)
    void write.finally(() => this.writes.delete(write)).catch(() => {})
    return write
  }

  async hold(requestId: string): Promise<void> {
    this.holds.add(requestId)
    await Promise.all(this.writes)
  }

  resume(requestId: string): void {
    this.holds.delete(requestId)
  }
}
