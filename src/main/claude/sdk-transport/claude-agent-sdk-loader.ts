import type * as ClaudeAgentSdk from '@anthropic-ai/claude-agent-sdk'

let claudeAgentSdk: Promise<typeof ClaudeAgentSdk> | null = null

/** Confines the SDK's executable-search env mutation and package failures to structured Claude. */
export function loadClaudeAgentSdk(): Promise<typeof ClaudeAgentSdk> {
  claudeAgentSdk ??= import('@anthropic-ai/claude-agent-sdk')
  return claudeAgentSdk
}
