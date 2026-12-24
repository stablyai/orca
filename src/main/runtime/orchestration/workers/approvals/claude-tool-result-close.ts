/** How Claude closed a permission prompt, from what its transcript records for that tool call
 *  (probes 2026-11-10/11/15, Claude 2.1.322): the hook decision it took, written with the
 *  tool_result, so an allowed command's only once it finishes, and that tool_result: a hook's deny
 *  message verbatim, the user's No, the 2:00 safety-check block, or the command's own output, which
 *  is an error when an allowed command fails. Hook events do not say this: a deny or a No fires no PostToolUse or PostToolUseFailure.
 *  A call a Code Mode script makes (2.1.332) records no hook decision, and its deny message reads
 *  `Permission denied for <tool>: <message>`. */
import { readClaudeTranscriptTailText } from '../../../../claude/transcripts/claude-transcript-tail-text'
import type { WorkerApprovalOutcome } from '../../../../../shared/orchestration/approvals/worker-approval-payload'

export type ClaudeToolResult = { isError: boolean; text: string }
/** What the transcript holds for one call so far: the hook decision Claude took, then its result. */
export type ClaudeToolRecord = {
  hookDecision: 'allow' | 'deny' | null
  result: ClaudeToolResult | null
}
export type ClaudeToolClose = 'hook-denied' | 'user-denied' | 'auto-denied' | 'ran' | 'other'

// Why a tail: the newest tool call's result is at the end of a transcript that can be many MB.
const TAIL_BYTES = 512 * 1024
const USER_DENIED = "The user doesn't want to proceed with this tool use"
const USER_STOPPED = 'STOP what you are doing'
const USER_FEEDBACK = 'the user said:'
const AUTO_DENIED = 'denied by a built-in Claude Code safety check'
const SCRIPT_CALL_DENIED = /^Permission denied for \S+: +/

/** Null until the transcript holds either for this call, or unless the path is a regular file: a FIFO
 *  or device would never finish a read. */
export async function readClaudeToolRecord(
  transcriptPath: string,
  toolUseId: string
): Promise<ClaudeToolRecord | null> {
  const text = await readClaudeTranscriptTailText(transcriptPath, TAIL_BYTES)
  if (text === null) {
    return null
  }
  const record: ClaudeToolRecord = { hookDecision: null, result: null }
  for (const line of text.split('\n')) {
    const entry = line.includes(toolUseId) ? parseLine(line) : null
    record.hookDecision ??= hookDecisionIn(entry, toolUseId)
    record.result ??= toolResultIn(entry, toolUseId)
  }
  return record.hookDecision || record.result ? record : null
}

function parseLine(line: string): unknown {
  try {
    return JSON.parse(line)
  } catch {
    return null
  }
}

/** `{type: 'attachment', attachment: {type: 'hook_permission_decision', decision, toolUseID}}`. */
function hookDecisionIn(entry: unknown, toolUseId: string): 'allow' | 'deny' | null {
  const attachment = isRecord(entry) && isRecord(entry.attachment) ? entry.attachment : null
  if (
    attachment?.type !== 'hook_permission_decision' ||
    attachment.toolUseID !== toolUseId ||
    (attachment.decision !== 'allow' && attachment.decision !== 'deny')
  ) {
    return null
  }
  return attachment.decision
}

function toolResultIn(entry: unknown, toolUseId: string): ClaudeToolResult | null {
  const content = isRecord(entry) && isRecord(entry.message) ? entry.message.content : null
  if (!Array.isArray(content)) {
    return null
  }
  for (const block of content) {
    if (isRecord(block) && block.type === 'tool_result' && block.tool_use_id === toolUseId) {
      return { isError: block.is_error === true, text: textOf(block.content) }
    }
  }
  return null
}

function textOf(content: unknown): string {
  if (typeof content === 'string') {
    return content
  }
  return Array.isArray(content)
    ? content
        .map((part) => (isRecord(part) && typeof part.text === 'string' ? part.text : ''))
        .join('')
    : ''
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** `ourDeny`: the message Orca's hook sent, so only that text, bare or behind Code Mode's prefix, is
 *  credited to Orca. */
export function claudeToolClose(result: ClaudeToolResult, ourDeny: string | null): ClaudeToolClose {
  if (!result.isError) {
    return 'ran'
  }
  const text = result.text.trim()
  if (ourDeny !== null && [text, text.replace(SCRIPT_CALL_DENIED, '')].includes(ourDeny.trim())) {
    return 'hook-denied'
  }
  if (result.text.startsWith(USER_DENIED)) {
    return 'user-denied'
  }
  return result.text.includes(AUTO_DENIED) ? 'auto-denied' : 'other'
}

/** A person's plain No or Esc, which tells Claude to stop and wait; a No with feedback ("the user
 *  said:") keeps the turn going (Claude 2.1.352). */
export function claudeUserStoppedTurn(result: ClaudeToolResult): boolean {
  return (
    claudeToolClose(result, null) === 'user-denied' &&
    result.text.includes(USER_STOPPED) &&
    !result.text.includes(USER_FEEDBACK)
  )
}

/** Whether Claude took Orca's hook answer for this call. Its record of the hook decision says so
 *  outright; without one (an older Claude, or a Code Mode script's call), only a result that answer
 *  alone gives: our deny text, or, after an allow, anything but a person's No or the auto-block,
 *  since an allowed command that fails records an error result too. */
export function claudeTookHookAnswer(
  record: ClaudeToolRecord,
  decision: 'allow' | 'deny',
  denyMessage: string
): boolean {
  if (record.hookDecision) {
    return record.hookDecision === decision
  }
  if (!record.result) {
    return false
  }
  const close = claudeToolClose(record.result, decision === 'deny' ? denyMessage : null)
  return decision === 'deny' ? close === 'hook-denied' : close === 'ran' || close === 'other'
}

// How each tool_result names a close Orca did not make; null says no more than "closed".
const CLOSE_HOW: Record<ClaudeToolClose, Pick<WorkerApprovalOutcome, 'by' | 'decision'> | null> = {
  ran: { by: 'worker-terminal', decision: 'allow' },
  'user-denied': { by: 'worker-terminal', decision: 'deny' },
  'auto-denied': { by: 'auto', decision: 'deny' },
  'hook-denied': null,
  other: null
}

/** Who closed a prompt Orca did not answer, from this call's result; null when it names no one. */
export function claudeToolCloseHow(
  result: ClaudeToolResult | null
): Pick<WorkerApprovalOutcome, 'by' | 'decision'> | null {
  return result ? CLOSE_HOW[claudeToolClose(result, null)] : null
}
