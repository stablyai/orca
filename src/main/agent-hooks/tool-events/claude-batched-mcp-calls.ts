// Orca's PostToolUse hook skips Claude's MCP tools, so plugins learn of the ones that ran from PostToolBatch.
import { readClaudeToolRecord } from '../../runtime/orchestration/workers/approvals/claude-tool-result-close'
import { claudeSubagentTranscriptPath } from '#shared/agent-hook-listener/providers/claude/transcripts/claude-subagent-transcript-path'
import {
  readAgentToolCall,
  readHookPayload,
  type AgentToolCall,
  type AgentToolCallOwner
} from './agent-tool-call-reader'

const MAX_REPORTED = 1024
// A Claude that still runs the older hook, which matched MCP tools, reports each call itself.
const reported = new Set<string>()

export function noteReportedClaudeMcpCall({ payload }: AgentToolCall): void {
  if (payload.callId && payload.tool.startsWith('mcp__')) {
    reported.add(payload.callId)
    if (reported.size > MAX_REPORTED) {
      reported.delete(reported.values().next().value ?? '')
    }
  }
}

/** The batch also lists refused and failed calls, unmarked; only Claude's transcript tells them apart. */
export async function readBatchedClaudeMcpCalls(
  body: unknown,
  owner: AgentToolCallOwner
): Promise<AgentToolCall[]> {
  const calls = readHookPayload(body)?.tool_calls
  const session = owner.providerSession?.transcriptPath
  const transcript =
    session && owner.toolAgentId !== undefined
      ? claudeSubagentTranscriptPath(session, owner.toolAgentId)
      : session
  const ran: AgentToolCall[] = []
  if (!Array.isArray(calls) || !transcript) {
    return ran
  }
  const ended = { ...owner, hookEventName: 'PostToolUse' }
  for (const payload of calls) {
    const call = readAgentToolCall('claude', { payload }, ended)
    const id = call?.payload.callId
    if (!call || !id || !call.payload.tool.startsWith('mcp__') || reported.delete(id)) {
      continue
    }
    const record = await readClaudeToolRecord(transcript, id).catch(() => null)
    if (record?.result?.isError === false) {
      ran.push(call)
    }
  }
  return ran
}
