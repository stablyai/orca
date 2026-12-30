/** `background` only hides the spinner; `poll` is a list nobody asked for, which never wakes a host. */
export type AiVaultRefreshArgs = {
  force?: boolean
  background?: boolean
  poll?: boolean
  reuseLoadedDepth?: boolean
}

/** Refreshes asked for while a scan runs, merged into the one refresh that follows it. */
export class AiVaultPendingRefresh {
  private queued = false
  private force = false
  private background = true
  private poll = true
  private foreground = false

  queue(args: AiVaultRefreshArgs, cached: boolean): void {
    this.queued = true
    this.force ||= args.force === true
    // Background-only if every queued caller was, or a cached answer is already on screen.
    this.background &&= args.background === true || cached
    // A cached answer only hides the spinner: a person's queued refresh stays theirs.
    this.poll &&= args.poll === true
    // Unlike `background`, a cached answer doesn't settle it: the refresh is still owed.
    this.foreground ||= args.background !== true
  }

  /** The merged refresh to run next, if any was queued; clears the queue. */
  take(): (AiVaultRefreshArgs & { foreground: boolean }) | null {
    if (!this.queued) {
      return null
    }
    const { force, background, poll, foreground } = this
    this.clear()
    return { force, background, poll, foreground }
  }

  clear(): void {
    this.queued = false
    this.force = false
    this.background = true
    this.poll = true
    this.foreground = false
  }
}
