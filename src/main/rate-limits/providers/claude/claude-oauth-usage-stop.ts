let stop = new AbortController()

/** Aborts once Claude OAuth usage is turned off. Take it when a read starts: turning usage back on hands out a new one, so the old read stays stopped. */
export function claudeOAuthUsageStopSignal(): AbortSignal {
  return stop.signal
}

export function stopClaudeOAuthUsage(): void {
  stop.abort()
  stop = new AbortController()
}
