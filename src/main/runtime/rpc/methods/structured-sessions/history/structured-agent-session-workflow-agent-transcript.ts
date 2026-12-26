// What one agent of a workflow run did, read from its own transcript on the host that runs the chat.

import { WorkflowAgentTranscriptParams } from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import {
  AGENT_SESSION_WORKFLOW_AGENT_TRANSCRIPT_METHOD,
  type AgentSessionWorkflowAgentTranscript
} from '../../../../../../shared/agent-session/background-tasks/agent-session-workflow-agent-transcript'
import { readClaudeWorkflowAgentTranscript } from '../../../../../claude/transcripts/claude-workflow-agent-transcript'
import { HISTORY_PAGE_CONTENT_BUDGET_BYTES } from '../../../../../native-chat/agent-session-wire/publication/history/agent-session-history-page-bounds'
import { defineMethod } from '../../../core'
import { boundNativeChatRpcPageByBytes } from '../../native-chat/native-chat-rpc-page-bounds'
import { sanitizeNativeChatRpcBlock } from '../../native-chat/native-chat-rpc-block-sanitize'
import { installedStructuredSessionHost } from '../creation/structured-agent-session-gate'

export const STRUCTURED_AGENT_SESSION_WORKFLOW_AGENT_TRANSCRIPT_METHODS = [
  defineMethod({
    name: AGENT_SESSION_WORKFLOW_AGENT_TRANSCRIPT_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WorkflowAgentTranscriptParams,
    handler: async (params, ctx): Promise<AgentSessionWorkflowAgentTranscript> => {
      const host = installedStructuredSessionHost(ctx, params.sessionId)
      const conversation = host?.deps.store.getConversation(params.sessionId)
      if (conversation?.provider !== 'claude') {
        return { status: 'missing' }
      }
      const read = await readClaudeWorkflowAgentTranscript(conversation, params, ctx.signal)
      if (read.status !== 'read') {
        return read
      }
      const page = boundNativeChatRpcPageByBytes(
        read.messages.map((message) => ({
          ...message,
          blocks: message.blocks.map((block) => sanitizeNativeChatRpcBlock(block, ctx.clientKind))
        })),
        read.hasMore,
        0,
        HISTORY_PAGE_CONTENT_BUDGET_BYTES
      )
      return { ...read, messages: page.messages, hasMore: page.hasMore }
    }
  })
]
