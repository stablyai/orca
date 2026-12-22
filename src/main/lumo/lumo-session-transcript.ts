import { unwrapLumoPastedText } from '../../shared/agent-hook-listener/providers/lumo/lumo-pasted-text'
import { LUMO_SESSION_ID } from '../../shared/agent-launch/startup/agent-resume-argv'
import { stripAntigravityOrcaContextPrefix } from '../../shared/agent-session/view/messages/antigravity-orca-context-prefix'
import { stripWin32LongPathPrefix } from '../../shared/file-access/windows-path-access'
import type { NativeChatBlock, NativeChatMessage } from '../../shared/native-chat/native-chat-types'
import { orcaDispatchTaskBodyOffset } from '../../shared/orchestration/workers/orca-dispatch-status-prompt'
import { extractString } from '../../shared/text/trimmed-string'
import { arrayValue, asRecord } from '../ai-vault/parsing/session-record-fields'

export function lumoSessionHeader(
  record: Record<string, unknown> | null,
  options: { includeSubagents?: boolean } = {}
) {
  if (record?.kind !== 'session' || record.seq !== 0) {
    return null
  }
  const body = asRecord(record.body)
  const sessionId = extractString(body?.session_id)
  const cwd = extractString(body?.cwd)
  if (
    body?.format !== 1 ||
    (body.subagent && !options.includeSubagents) ||
    !cwd ||
    !sessionId ||
    !LUMO_SESSION_ID.test(sessionId)
  ) {
    return null
  }
  return { sessionId, cwd: stripWin32LongPathPrefix(cwd), model: extractString(body.model) }
}

export function lumoMessageText(role: 'user' | 'assistant', value: unknown): string | null {
  const text = extractString(value)
  if (!text || role === 'assistant') {
    return text
  }
  const prompt = stripAntigravityOrcaContextPrefix(text)
  return extractString(unwrapLumoPastedText(prompt.slice(orcaDispatchTaskBodyOffset(prompt) ?? 0)))
}

export function decodeLumoTranscriptMessage(
  record: Record<string, unknown>
): NativeChatMessage | null {
  const { kind, ts, seq } = record
  const body = asRecord(record.body)
  if (!body || (kind !== 'user' && kind !== 'assistant' && kind !== 'tool_result')) {
    return null
  }
  const blocks: NativeChatBlock[] = []
  if (kind === 'tool_result') {
    const callId = extractString(body.call_id)
    if (callId && typeof body.content === 'string') {
      blocks.push({
        type: 'tool-result',
        callId,
        output: body.content,
        isError: body.is_error === true
      })
    }
  } else {
    const text = lumoMessageText(kind, body.text)
    if (text) {
      blocks.push({ type: 'text', text })
    }
    if (kind === 'assistant') {
      for (const value of arrayValue(body.tool_calls)) {
        const call = asRecord(value)
        const callId = extractString(call?.id)
        const name = extractString(call?.name)
        if (callId && name) {
          blocks.push({ type: 'tool-call', callId, name, input: call?.arguments })
        }
      }
    }
  }
  if (!blocks.length) {
    return null
  }
  return {
    id: `lumo-${String(seq)}`,
    role: kind === 'tool_result' ? 'tool' : kind,
    timestamp: typeof ts === 'number' ? ts : null,
    source: 'transcript',
    blocks
  }
}
