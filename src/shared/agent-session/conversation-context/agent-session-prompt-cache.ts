/** The main thread's prompt cache as its last request left it. */
export type AgentSessionPromptCacheClock = {
  /** When that request started, on the host's clock: the cache lives from here. */
  requestedAt: number
  ttlMs: number
  /** That request's prompt size. */
  contextTokens: number
}
