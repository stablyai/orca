/** Windows open since before a move's edits arrived: until they read them, they cannot drop them. */
export class UnreadMovedDrafts {
  private readonly windowsByServer = new Map<string, Set<string>>()

  arrived(environmentId: string, openWindows: readonly string[]): void {
    this.windowsByServer.set(environmentId, new Set(openWindows))
  }

  isUnreadBy = (environmentId: string, windowKey: string): boolean =>
    this.windowsByServer.get(environmentId)?.has(windowKey) === true

  /** True when this was the window's first read of them. */
  noteRead(environmentId: string, windowKey: string): boolean {
    return this.windowsByServer.get(environmentId)?.delete(windowKey) === true
  }

  remove(environmentId: string): void {
    this.windowsByServer.delete(environmentId)
  }

  clear(): void {
    this.windowsByServer.clear()
  }
}
