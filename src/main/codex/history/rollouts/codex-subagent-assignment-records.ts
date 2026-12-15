import { readRecord, readString } from '../../app-server/codex-item-field-readers'
import { codexSubagentPathSegments } from '../../../../shared/agent-hook-listener/providers/codex/codex-agent-path'

const MAX_RECORD_CHARS = 256 * 1024
const MAX_ASSIGNMENT_CHARS = 128 * 1024
const SPAWN_WINDOW_MS = 5 * 60 * 1000

export type CodexAssignmentEnvelope = {
  childThreadId: string
  parentThreadId: string
  agentPath: string
  parentPath: string
  taskName: string
  createdAt: number
  assignedAt: number
}

export type CodexRecoveredAssignment = {
  callId: string
  prompt: string
  parentThreadId: string
  childThreadId: string
  parentTurnId: string | null
}

export type CodexAssignmentMatch =
  | { kind: 'found'; assignment: CodexRecoveredAssignment }
  | { kind: 'missing' | 'ambiguous' }

function parseRecord(line: string): Record<string, unknown> | null {
  if (line.length > MAX_RECORD_CHARS) {
    return null
  }
  try {
    const record: unknown = JSON.parse(line)
    return typeof record === 'object' && record !== null && !Array.isArray(record)
      ? readRecord(record)
      : null
  } catch {
    return null
  }
}

function timestamp(value: unknown): number | null {
  const at = typeof value === 'string' ? Date.parse(value) : Number.NaN
  return Number.isFinite(at) ? at : null
}

export function headerOf(text: string): Record<string, unknown> | null {
  const first = parseRecord(text.split('\n', 1)[0] ?? '')
  return first?.type === 'session_meta' ? readRecord(first.payload) : null
}

/** Only a provider-addressed NEW_TASK authenticates the child; developer text is never inspected. */
export function codexAssignmentEnvelope(
  text: string,
  childThreadId: string,
  parentThreadId: string
): CodexAssignmentEnvelope | null {
  const header = headerOf(text)
  const spawn = readRecord(readRecord(readRecord(header?.source).subagent).thread_spawn)
  const agentPath = readString(spawn, 'agent_path')
  const segments = codexSubagentPathSegments(agentPath)
  const createdAt = timestamp(header?.timestamp)
  if (
    header?.id !== childThreadId ||
    spawn.parent_thread_id !== parentThreadId ||
    !agentPath ||
    segments.length < 2 ||
    segments[0] !== 'root' ||
    agentPath !== `/${segments.join('/')}` ||
    segments.some((part) => !/^[a-zA-Z0-9_-]+$/.test(part)) ||
    createdAt === null
  ) {
    return null
  }
  const separator = agentPath.lastIndexOf('/')
  const parentPath = agentPath.slice(0, separator)
  const taskName = agentPath.slice(separator + 1)
  const expectedHeader = `Message Type: NEW_TASK\nTask name: ${agentPath}\nSender: ${parentPath}\nPayload:\n`
  for (const line of text.split('\n')) {
    const record = parseRecord(line)
    const payload = readRecord(record?.payload)
    if (
      record?.type !== 'response_item' ||
      payload.type !== 'agent_message' ||
      payload.author !== parentPath ||
      payload.recipient !== agentPath
    ) {
      continue
    }
    const assignedAt = timestamp(record.timestamp)
    const metadata = readRecord(payload.internal_chat_message_metadata_passthrough)
    const provenance = Array.isArray(metadata.content_item_metadata)
      ? metadata.content_item_metadata.some((entry) => {
          const source = readRecord(readRecord(entry).provenance)
          return source.type === 'tool' && source.namespace === 'collaboration'
        })
      : false
    const content = Array.isArray(payload.content) ? payload.content : []
    if (
      assignedAt === null ||
      assignedAt < createdAt ||
      assignedAt > createdAt + SPAWN_WINDOW_MS ||
      !provenance ||
      !content.some((part) => {
        const item = readRecord(part)
        return item.type === 'input_text' && item.text === expectedHeader
      })
    ) {
      continue
    }
    return { childThreadId, parentThreadId, agentPath, parentPath, taskName, createdAt, assignedAt }
  }
  return null
}

/** Match one exact parent spawn, never an inherited assignment or a later follow-up. */
export function codexAssignmentFromParentCalls(
  text: string,
  envelope: CodexAssignmentEnvelope,
  inherited: boolean
): CodexAssignmentMatch {
  if (!inherited && headerOf(text)?.id !== envelope.parentThreadId) {
    return { kind: 'missing' }
  }
  const matcher = createAssignmentMatcher(envelope, inherited)
  for (const line of text.split('\n')) {
    matcher.consume(line)
  }
  return matcher.result()
}

export function createAssignmentMatcher(envelope: CodexAssignmentEnvelope, inherited: boolean) {
  let ambiguous = false
  let owner: string | null = inherited ? null : envelope.parentThreadId
  let turnId: string | null = null
  const candidates = new Map<string, CodexRecoveredAssignment>()
  const outputs = new Map<string, Record<string, unknown> | null>()
  function consume(line: string): void {
    const record = parseRecord(line)
    const payload = readRecord(record?.payload)
    if (record?.type === 'session_meta') {
      owner = readString(payload, 'id')
      turnId = null
      return
    }
    if (record?.type === 'turn_context') {
      turnId = readString(payload, 'turn_id')
      return
    }
    if (
      owner === envelope.parentThreadId &&
      record?.type === 'response_item' &&
      payload.type === 'function_call_output'
    ) {
      const callId = readString(payload, 'call_id')
      const output = readString(payload, 'output')
      if (callId && candidates.has(callId)) {
        outputs.set(callId, output === null ? null : parseRecord(output))
      }
      return
    }
    if (
      owner !== envelope.parentThreadId ||
      record?.type !== 'response_item' ||
      payload.type !== 'function_call' ||
      payload.name !== 'spawn_agent' ||
      (Array.isArray(payload.encrypted_function_args) &&
        payload.encrypted_function_args.length > 0) ||
      typeof payload.encrypted_content === 'string' ||
      (payload.namespace !== undefined &&
        payload.namespace !== null &&
        payload.namespace !== 'collaboration')
    ) {
      return
    }
    const at = timestamp(record.timestamp)
    const callId = readString(payload, 'call_id')
    const args = readString(payload, 'arguments')
    if (
      at === null ||
      at < envelope.createdAt - SPAWN_WINDOW_MS ||
      at > envelope.assignedAt ||
      !callId ||
      !args ||
      args.length > MAX_RECORD_CHARS
    ) {
      return
    }
    const input = parseRecord(args)
    const prompt = readString(input ?? {}, 'message') ?? readString(input ?? {}, 'prompt')
    if (
      input?.task_name !== envelope.taskName ||
      !prompt?.trim() ||
      prompt.length > MAX_ASSIGNMENT_CHARS
    ) {
      return
    }
    if (candidates.has(callId) && candidates.get(callId)?.prompt !== prompt) {
      ambiguous = true
      return
    }
    if (candidates.size >= 64) {
      ambiguous = true
      return
    }
    candidates.set(callId, {
      callId,
      prompt,
      parentThreadId: envelope.parentThreadId,
      childThreadId: envelope.childThreadId,
      parentTurnId: turnId
    })
  }
  function result(): CodexAssignmentMatch {
    if (ambiguous) {
      return { kind: 'ambiguous' }
    }
    const exact: CodexRecoveredAssignment[] = []
    for (const candidate of candidates.values()) {
      const output = outputs.get(candidate.callId)
      if (!output || output.error !== undefined || output.success === false) {
        continue
      }
      const childId = readString(output, 'agent_id') ?? readString(output, 'thread_id')
      const taskPath = readString(output, 'task_name')
      if (
        (childId && childId !== envelope.childThreadId) ||
        (taskPath && taskPath !== envelope.agentPath)
      ) {
        continue
      }
      if (childId === envelope.childThreadId) {
        exact.push(candidate)
      }
    }
    if (exact.length === 1) {
      return { kind: 'found', assignment: exact[0]! }
    }
    if (exact.length > 1) {
      return { kind: 'ambiguous' }
    }
    return { kind: 'missing' }
  }

  return { consume, result }
}
