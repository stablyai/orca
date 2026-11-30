/** Whether a Codex rollout shows a turn stuck after a tool returned. Codex writes each model item
 *  (reasoning, a message, a tool call) once it ends, so a reply streaming or stuck after a tool
 *  leaves the tool's output as the last item; the caller's quiet time tells the two apart. */

const CALLS = new Set(['function_call', 'custom_tool_call', 'local_shell_call'])
// A new, finished or aborted turn: no tool return is pending a reply.
const TURN_EVENTS = new Set(['task_started', 'task_complete', 'turn_aborted'])

/** When the newest tool output was written, if every call before it returned and nothing followed.
 *  A tail that starts mid-file must show where the batch began: a call made before it may still run. */
export function codexToolReturnWithoutReply(rollout: string): number | null {
  // A row still being appended may be the reply this would say never came.
  if (!rollout.endsWith('\n')) {
    return null
  }
  const open = new Set<string>()
  let returnedAt: number | null = null
  // The file's start, or a model item or turn edge, after which every open call is in view.
  let anchored = false
  for (const [index, line] of rollout.split('\n').entries()) {
    if (line.trim() === '') {
      continue
    }
    const row = parseRow(line)
    // Only the tail's first line may be cut by the read.
    if (!row) {
      if (index > 0) {
        return null
      }
      continue
    }
    anchored ||= row.type === 'session_meta'
    const payload = isRecord(row.payload) ? row.payload : null
    const kind = payload?.type
    const callId = typeof payload?.call_id === 'string' ? payload.call_id : undefined
    if (row.type === 'response_item' && typeof kind === 'string' && CALLS.has(kind)) {
      returnedAt = null
      if (callId) {
        open.add(callId)
      }
    } else if (
      row.type === 'response_item' &&
      typeof kind === 'string' &&
      kind.endsWith('_call_output')
    ) {
      if (callId) {
        open.delete(callId)
      }
      const at = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : Number.NaN
      returnedAt = Number.isFinite(at) ? at : null
    } else if (
      row.type === 'response_item' ||
      row.type === 'compacted' ||
      isTurnEvent(row.type, kind)
    ) {
      returnedAt = null
      open.clear()
      anchored = true
    }
  }
  return anchored && open.size === 0 ? returnedAt : null
}

function isTurnEvent(type: unknown, kind: unknown): boolean {
  return type === 'event_msg' && typeof kind === 'string' && TURN_EVENTS.has(kind)
}

function parseRow(line: string): Record<string, unknown> | null {
  if (!line.startsWith('{')) {
    return null
  }
  try {
    const row: unknown = JSON.parse(line)
    return isRecord(row) ? row : null
  } catch {
    return null
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
