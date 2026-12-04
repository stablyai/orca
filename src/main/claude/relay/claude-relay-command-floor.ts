type CommandFloorEntry = { seq: number; state: 'queued' | 'started' }
type CommandFloorEnd = { seq: number; uuid?: string; idle?: true }

const MAX_TRACKED_COMMANDS = 576
const TYPE_PREFIX = '{"type":"'
const NEEDLES: Readonly<Record<string, string | null>> = {
  stream_event: '"message_st',
  assistant: '"tool_use"',
  user: '"tool_result"',
  system: '"task_',
  result: null,
  command_lifecycle: null
}
const UNORDERED_NEEDLES = [
  '"message_st',
  '"assistant"',
  '"result"',
  '"tool_result"',
  '"task_',
  '"command_lifecycle"'
]

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Fast-path pre-filter + JSON parse for lines relevant to the Claude relay ack floor. */
export function parseClaudeRelayAckFloorFrame(
  line: string,
  hasOpenCommands: boolean
): Record<string, unknown> | null {
  const type = line.startsWith(TYPE_PREFIX)
    ? line.slice(TYPE_PREFIX.length, line.indexOf('"', TYPE_PREFIX.length))
    : null
  const needle = type === null ? null : NEEDLES[type]
  const commandRelevant =
    hasOpenCommands &&
    (type === 'user' ||
      type === 'control_response' ||
      (type === null && (line.includes('"user"') || line.includes('"control_response"'))) ||
      ((type === 'system' || type === null) && line.includes('"session_state_changed"')))
  if (!commandRelevant && (needle === undefined || (needle !== null && !line.includes(needle)))) {
    return null
  }
  if (!commandRelevant && type === null && !UNORDERED_NEEDLES.some((key) => line.includes(key))) {
    return null
  }
  try {
    const frame: unknown = JSON.parse(line)
    return isRecord(frame) ? frame : null
  } catch {
    return null
  }
}

/**
 * Holds the relay ack floor at each acknowledged `command_lifecycle: queued | started` frame until
 * that send's echo, result, terminal lifecycle, or idle release lands, so a crash before echo
 * replays the provider hold on reattach instead of reconciling the held send to `unknown`.
 */
export function createClaudeRelayCommandFloor() {
  const commands = new Map<string, CommandFloorEntry>()
  const ends: CommandFloorEnd[] = []

  const track = (uuid: string, seq: number, state: 'queued' | 'started'): void => {
    const existing = commands.get(uuid)
    if (existing) {
      if (state === 'queued' && existing.state === 'started') {
        return
      }
      commands.delete(uuid)
      commands.set(uuid, { seq: Math.max(existing.seq, seq), state })
      return
    }
    if (commands.size >= MAX_TRACKED_COMMANDS) {
      const oldest = commands.keys().next().value
      if (oldest !== undefined) {
        commands.delete(oldest)
      }
    }
    commands.set(uuid, { seq, state })
  }

  const endIfTracked = (seq: number, uuid: unknown): void => {
    if (typeof uuid === 'string' && commands.has(uuid)) {
      ends.push({ seq, uuid })
    }
  }

  return {
    hasOpen: (): boolean => commands.size > 0,
    keepAfter: (seq: number): void => {
      for (const [uuid, entry] of commands) {
        if (entry.seq <= seq) {
          commands.delete(uuid)
        }
      }
    },
    released: (seq: number): void => {
      for (const [uuid, entry] of commands) {
        if (entry.seq <= seq) {
          commands.delete(uuid)
        }
      }
    },
    observe: (seq: number, frame: Record<string, unknown>): void => {
      if (frame.type === 'command_lifecycle') {
        const uuid = typeof frame.command_uuid === 'string' ? frame.command_uuid : ''
        if (!uuid) {
          return
        }
        const state = frame.state
        if (state === 'started' || state === 'queued') {
          track(uuid, seq, state)
        } else if (state === 'cancelled' || state === 'discarded' || state === 'refused') {
          endIfTracked(seq, uuid)
        } else if (state === 'completed' && commands.get(uuid)?.state === 'queued') {
          ends.push({ seq, uuid })
        }
        return
      }
      if (commands.size === 0) {
        return
      }
      if (frame.type === 'user') {
        endIfTracked(seq, frame.uuid)
        endIfTracked(seq, frame.user_message_uuid)
      } else if (frame.type === 'result') {
        endIfTracked(seq, frame.user_message_uuid)
        if (Array.isArray(frame.user_message_uuids)) {
          for (const member of frame.user_message_uuids) {
            endIfTracked(seq, member)
          }
        }
      } else if (frame.type === 'control_response') {
        const outer = isRecord(frame.response) ? frame.response : null
        const inner = outer && isRecord(outer.response) ? outer.response : null
        if (inner && Array.isArray(inner.cancelled)) {
          for (const member of inner.cancelled) {
            endIfTracked(seq, member)
          }
        }
      } else if (
        frame.type === 'system' &&
        frame.subtype === 'session_state_changed' &&
        frame.state === 'idle'
      ) {
        ends.push({ seq, idle: true })
      }
    },
    floor: (through: number): number | null => {
      const due = ends.findIndex((end) => end.seq > through)
      for (const end of ends.splice(0, due === -1 ? ends.length : due)) {
        if (end.uuid !== undefined) {
          if ((commands.get(end.uuid)?.seq ?? Number.POSITIVE_INFINITY) <= end.seq) {
            commands.delete(end.uuid)
          }
        } else if (end.idle) {
          for (const [uuid, entry] of commands) {
            if (entry.state === 'started' && entry.seq <= end.seq) {
              commands.delete(uuid)
            }
          }
        }
      }
      return commands.size === 0 ? null : Math.min(...[...commands.values()].map((c) => c.seq))
    }
  }
}
