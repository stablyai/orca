import { OptionsParams } from '#shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { defineMethod } from '../../../core'
import { requireInstalledStructuredHost } from '../creation/structured-agent-session-gate'

export const STRUCTURED_AGENT_SESSION_CONVERSATION_MARKDOWN_METHOD = defineMethod({
  name: 'agentSession.conversationMarkdown',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' },
  params: OptionsParams,
  handler: async (
    { sessionId },
    ctx
  ): Promise<RpcResultByMethod['agentSession.conversationMarkdown']> => {
    const host = await requireInstalledStructuredHost(ctx, sessionId)
    const { journalConversationMarkdown } =
      await import('../../../../../ai-vault/transcripts/journal-conversation-markdown')
    const { recoverImportedMarkdown } =
      await import('../../../../../ai-vault/transcripts/recover-imported-markdown')
    return journalConversationMarkdown(
      await host.journalReads(sessionId),
      (items) => recoverImportedMarkdown(host.deps, sessionId, items, ctx.signal),
      ctx.signal,
      Boolean(host.deps.store.getRecord(sessionId)?.forkedFrom)
    )
  }
})
