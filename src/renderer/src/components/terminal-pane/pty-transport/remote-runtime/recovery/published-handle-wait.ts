/** While the pane listens for the terminal the host publishes in its place, a recovery can leave the search to that. */
export class PublishedHandleWait {
  private stopListening: (() => void) | null = null
  private recoveryEpoch: number | null = null

  get isListening(): boolean {
    return this.stopListening !== null
  }

  listen(stop: () => void): void {
    this.stopListening = stop
  }

  /** From here on, this recovery waits for the host to publish. */
  handOver(recoveryEpoch: number): void {
    this.recoveryEpoch = recoveryEpoch
  }

  /** Then only that recovery is blocked: a newer one is a fresh attempt, not a repeated stale send. */
  wasHandedOver(recoveryEpoch: number): boolean {
    return this.isListening && this.recoveryEpoch === recoveryEpoch
  }

  stop(): void {
    this.stopListening?.()
    this.stopListening = null
    this.recoveryEpoch = null
  }
}
