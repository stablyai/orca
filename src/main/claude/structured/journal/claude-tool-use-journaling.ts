import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { isOrcaWorkerStartTool } from '../../../../shared/cli/orca-cli-invocations'
import { writeMcpAppRow } from '../../../native-chat/mcp-apps/mcp-app-row-write'
import type { ClaudeRowStamp } from '../../subagents/claude-provisional-row-corrections'
import type { ClaudeMessageJournalContext } from './claude-message-journaling'
import {
  claudeToolBody,
  claudeToolIdentity,
  type ClaudeMessageEnvelope,
  type ClaudeToolUse
} from './claude-structured-item-translation'

export function journalClaudeToolUse(
  ctx: ClaudeMessageJournalContext,
  tool: ClaudeToolUse,
  envelope: ClaudeMessageEnvelope,
  stamp: ClaudeRowStamp
): void {
  ctx.tools.set(tool.id, tool)
  // Record child-owned calls here: grandchild frames name their tool IDs, absent from the root transcript.
  if (envelope.parentToolUseId) {
    ctx.toolOrigins.recordChildOwned(tool.id, envelope.parentToolUseId)
  } else {
    ctx.toolOrigins.recordTopLevel(
      tool.id,
      ctx.turn.identity && !isOrcaWorkerStartTool(tool.name, tool.input)
        ? agentJournalItemKey(ctx.turn.identity)
        : undefined
    )
  }
  const toolIdentity = claudeToolIdentity(envelope.sessionId, tool.id)
  const toolBody = claudeToolBody({ tool })
  const toolOptions = stamp(toolIdentity, toolBody)
  ctx.sink.appendItem(toolIdentity, toolBody, { ...toolOptions, lifecycle: true })
  ctx.mcpApps?.start(tool, envelope.parentToolUseId, (mcpApp, prior) => {
    if (ctx.tools.get(tool.id) !== tool) {
      return
    }
    const body = {
      ...toolBody,
      mcpAppView: mcpApp,
      ...(mcpApp.cancelled && toolBody.kind === 'tool-call' ? { state: 'failed' as const } : {})
    }
    const options = stamp(toolIdentity, body, toolOptions.turnScope)
    writeMcpAppRow(ctx.sink, toolIdentity, body, options, prior)
  })
}
