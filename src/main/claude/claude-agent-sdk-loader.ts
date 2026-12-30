import type * as ClaudeAgentSdk from '@anthropic-ai/claude-agent-sdk'
import { memoizeSuccessfulLoad } from '#shared/concurrency/memoize-successful-load'

// Lazy import confines SDK env mutation to structured Claude.
export const loadClaudeAgentSdk = memoizeSuccessfulLoad(
  () => import('@anthropic-ai/claude-agent-sdk')
)

/** SDK `query()` writes CLAUDE_AGENT_SDK_VERSION onto host `process.env` synchronously; restore it. */
export function queryClaudeAgentSdk(
  queryImpl: typeof ClaudeAgentSdk.query,
  params: Parameters<typeof ClaudeAgentSdk.query>[0]
): ReturnType<typeof ClaudeAgentSdk.query> {
  const previous = process.env.CLAUDE_AGENT_SDK_VERSION
  try {
    return queryImpl(params)
  } finally {
    if (previous === undefined) {
      delete process.env.CLAUDE_AGENT_SDK_VERSION
    } else {
      process.env.CLAUDE_AGENT_SDK_VERSION = previous
    }
  }
}
