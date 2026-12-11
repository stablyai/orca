import type * as ClaudeAgentSdk from '@anthropic-ai/claude-agent-sdk'

// Lazy import confines SDK env mutation to structured Claude; a failed load is retried, not cached.
let claudeAgentSdk: Promise<typeof ClaudeAgentSdk> | null = null

export function loadClaudeAgentSdk(): Promise<typeof ClaudeAgentSdk> {
  if (!claudeAgentSdk) {
    const pending = import('@anthropic-ai/claude-agent-sdk').catch((error: unknown) => {
      if (claudeAgentSdk === pending) {
        claudeAgentSdk = null
      }
      throw error
    })
    claudeAgentSdk = pending
  }
  return claudeAgentSdk
}
