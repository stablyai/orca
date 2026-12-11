import type * as ClaudeAgentSdk from '@anthropic-ai/claude-agent-sdk'
import { memoizeSuccessfulLoad } from '../../shared/concurrency/memoize-successful-load'

// Lazy import confines SDK env mutation to structured Claude.
export const loadClaudeAgentSdk: () => Promise<typeof ClaudeAgentSdk> = memoizeSuccessfulLoad(
  () => import('@anthropic-ai/claude-agent-sdk')
)
