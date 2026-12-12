import { memoizeSuccessfulLoad } from '../../shared/concurrency/memoize-successful-load'

// Lazy import confines SDK env mutation to structured Claude.
export const loadClaudeAgentSdk = memoizeSuccessfulLoad(
  () => import('@anthropic-ai/claude-agent-sdk')
)
