/**
 * Reads Pi's session stats one request at a time, and once more after it if asked meanwhile: a
 * reattach's replay of many turn ends reads Pi's current stats once or twice, not once each.
 */
export class PiRpcUsageRefresh {
  private state: 'idle' | 'asking' | 'again' = 'idle'

  constructor(
    private readonly read: () => Promise<unknown>,
    private readonly apply: (stats: unknown) => void,
    private readonly diagnostic?: (error: unknown) => void
  ) {}

  refresh(): void {
    if (this.state !== 'idle') {
      this.state = 'again'
      return
    }
    this.state = 'asking'
    void this.read()
      .then(this.apply)
      .catch((error: unknown) => this.diagnostic?.(error))
      .finally(() => {
        const again = this.state === 'again'
        this.state = 'idle'
        if (again) {
          this.refresh()
        }
      })
  }
}
