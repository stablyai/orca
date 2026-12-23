import type { CodexHookReviewResult } from '../../../../../../shared/agent-session/requests/approvals/codex-hook-review'
import { HookReviewParams } from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-hook-review-params'
import { defineMethod } from '../../../core'
import { installedStructuredSessionHost } from '../creation/structured-agent-session-gate'

export const STRUCTURED_AGENT_SESSION_HOOK_REVIEW_METHOD = defineMethod({
  name: 'agentSession.hookReview',
  permission: 'workspace',
  share: 'not-shared',
  params: HookReviewParams,
  handler: async ({ sessionId, ...operation }, ctx): Promise<CodexHookReviewResult> => {
    if (ctx.caller?.kind !== 'desktop' || ctx.plugin) {
      return { status: 'refused' }
    }
    const host = installedStructuredSessionHost(ctx, sessionId)
    const record = host?.deps.store.getRecord(sessionId)
    if (record?.provider !== 'codex') {
      return { status: 'unavailable' }
    }
    const review = host?.deps.agents.registration(record.provider)?.adapter.reviewHooks
    return (await review?.(sessionId, operation)) ?? { status: 'unavailable' }
  }
})
