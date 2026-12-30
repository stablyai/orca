import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '#shared/agent-launch/permissions/agent-chat-permission-mode-option-id'
import type { AgentChatPermissionMode } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import { extractString } from '#shared/text/trimmed-string'
import { parseJsonObject } from '../../ai-vault/parsing/session-json-object'
import { asRecord } from '../../ai-vault/parsing/session-record-fields'
import { readClaudeTranscriptTailText } from '../../claude/transcripts/claude-transcript-tail-text'
import { reportedCodexPermissionMode } from '../../codex/structured/threads/codex-structured-thread-open'

const TAIL_BYTES = 2 * 1024 * 1024

const CLAUDE_MODES: Record<string, AgentChatPermissionMode> = {
  default: 'ask',
  plan: 'ask',
  acceptEdits: 'accept-edits',
  auto: 'auto',
  bypassPermissions: 'full-access'
}

const LOOSENESS: readonly string[] = ['ask', 'accept-edits', 'auto', 'full-access']

type RunOptions = { model?: string; effort?: string; permissionMode?: string }

function claudeRunOptions(record: Record<string, unknown>): RunOptions {
  const mode = CLAUDE_MODES[extractString(record.permissionMode) ?? '']
  const model =
    record.type === 'assistant' && record.isSidechain !== true
      ? extractString(asRecord(record.message)?.model)
      : null
  return {
    ...(mode ? { permissionMode: mode } : {}),
    // A line Claude Code wrote itself names no model.
    ...(model && !model.startsWith('<') ? { model, ...effortOf(record) } : {})
  }
}

function codexRunOptions(record: Record<string, unknown>): RunOptions {
  const turn = record.type === 'turn_context' ? asRecord(record.payload) : null
  const model = extractString(turn?.model)
  if (!turn || !model) {
    return {}
  }
  const mode = reportedCodexPermissionMode({ ...turn, sandbox: turn.sandbox_policy })
  return {
    model,
    ...effortOf(turn),
    ...(mode ? { permissionMode: mode === 'read-only' ? 'ask' : mode } : {})
  }
}

function effortOf(record: Record<string, unknown>): Pick<RunOptions, 'effort'> {
  const effort = extractString(record.effort)
  return effort ? { effort } : {}
}

/** A conversation's chat goes on with the model and effort it last ran on, not the new-chat pick,
 *  and never with more access than its terminal had or Settings gives. */
export async function adoptedRunOptions(
  agent: string,
  transcriptPath: string,
  seed: Readonly<Record<string, string>> | undefined
): Promise<Readonly<Record<string, string>> | undefined> {
  const read = agent === 'claude' ? claudeRunOptions : agent === 'codex' ? codexRunOptions : null
  const tail = read && (await readClaudeTranscriptTailText(transcriptPath, TAIL_BYTES))
  if (!read || !tail) {
    return seed
  }
  let last: RunOptions = {}
  for (const line of tail.split('\n').toReversed()) {
    const record = parseJsonObject(line)
    last = { ...(record ? read(record) : {}), ...last }
    if (last.model && last.permissionMode) {
      break
    }
  }
  const { permissionMode, ...run } = last
  const seeded = seed?.[AGENT_CHAT_PERMISSION_MODE_OPTION_ID]
  const access =
    permissionMode && seeded && LOOSENESS.indexOf(permissionMode) < LOOSENESS.indexOf(seeded)
      ? permissionMode
      : seeded
  return {
    ...(run.model ? run : seed),
    ...(access ? { [AGENT_CHAT_PERMISSION_MODE_OPTION_ID]: access } : {})
  }
}
