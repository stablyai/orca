/** One refresh per catalog at a time; later callers share the one in flight. */
export class InFlightRefreshes<T> {
  private readonly pending = new Map<string, Promise<T>>()

  run(sourceId: string, start: () => Promise<T>): Promise<T> {
    const inFlight = this.pending.get(sourceId)
    if (inFlight) {
      return inFlight
    }
    const refresh = start().finally(() => {
      if (this.pending.get(sourceId) === refresh) {
        this.pending.delete(sourceId)
      }
    })
    this.pending.set(sourceId, refresh)
    return refresh
  }

  /** Catalogs with a refresh in flight. */
  active(): string[] {
    return [...this.pending.keys()]
  }

  /** Resolves once the catalog's in-flight refresh, if any, has finished either way. */
  async settled(sourceId: string): Promise<void> {
    await this.pending.get(sourceId)?.catch(() => undefined)
  }
}
