/** Whether a Codex rollout shows a turn stuck after a tool returned. Codex writes each model item
 *  (reasoning, a message, a tool call) once it ends, so a reply streaming or stuck after a tool
 *  leaves the tool's output as the last item; the caller's screen and quiet time tell the two apart.
 *  Codex's PostToolUse hook comes only for a call that succeeded, so open calls are read from here. */

// A new, finished or aborted turn: no tool return is pending a reply.
const TURN_EVENTS = new Set(['task_started', 'task_complete', 'turn_aborted'])

/** When the newest tool output was written, if no call the tail shows is still open and nothing
 *  followed. A call with no output row of its own (a web search) is its own return. */
export function codexToolReturnWithoutReply(rollout: string): number | null {
  // A row still being appended may be the reply this would say never came.
  if (!rollout.endsWith('\n')) {
    return null
  }
  const open = new Set<string>()
  let returnedAt: number | null = null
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
    const payload = isRecord(row.payload) ? row.payload : null
    const kind = typeof payload?.type === 'string' ? payload.type : ''
    const callId = typeof payload?.call_id === 'string' ? payload.call_id : undefined
    const at = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : Number.NaN
    if (row.type === 'event_msg' && TURN_EVENTS.has(kind)) {
      returnedAt = null
      open.clear()
    } else if (row.type === 'compacted') {
      returnedAt = null
    } else if (row.type === 'response_item' && kind.endsWith('_call_output')) {
      if (callId) {
        open.delete(callId)
      }
      returnedAt = Number.isFinite(at) ? at : null
    } else if (row.type === 'response_item' && kind.endsWith('_call')) {
      if (callId) {
        open.add(callId)
        returnedAt = null
      } else {
        returnedAt = Number.isFinite(at) ? at : null
      }
    } else if (row.type === 'response_item') {
      // The model wrote something after the tool: not stuck there. Earlier calls may still run.
      returnedAt = null
    }
  }
  return open.size === 0 ? returnedAt : null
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
