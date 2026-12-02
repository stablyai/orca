// Reading an image-capable agent's one-off run: where its image went, and why it failed.
import type { AvatarGenerationFailure } from '../../shared/avatar-generation/avatar-generation-contract'

const SAFE_ID = /^[A-Za-z0-9-]+$/
const ANTIGRAVITY_CONVERSATION_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_CONVERSATION_IDS = 32

export function isAntigravityConversationId(value: string): boolean {
  return ANTIGRAVITY_CONVERSATION_ID.test(value)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function jsonLines(stdout: string): Record<string, unknown>[] {
  const records: Record<string, unknown>[] = []
  for (const line of stdout.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed.startsWith('{')) {
      continue
    }
    try {
      const value: unknown = JSON.parse(trimmed)
      if (isRecord(value)) {
        records.push(value)
      }
    } catch {
      // Agents interleave plain log lines with their JSON events.
    }
  }
  return records
}

/** `codex exec --json` names its thread first; the image tool saves under that thread's id. */
export function codexThreadId(stdout: string): string | null {
  for (const record of jsonLines(stdout)) {
    if (record.type === 'thread.started' && typeof record.thread_id === 'string') {
      // The id becomes a path segment, so only accept what Codex actually issues.
      return SAFE_ID.test(record.thread_id) ? record.thread_id : null
    }
  }
  return null
}

function pushAntigravityId(value: unknown, into: string[], seen: Set<string>): void {
  if (typeof value !== 'string' || into.length >= MAX_CONVERSATION_IDS) {
    return
  }
  if (!isAntigravityConversationId(value)) {
    return
  }
  const key = value.toLowerCase()
  if (!seen.has(key)) {
    seen.add(key)
    into.push(value)
  }
}

/** agy's stream-json conversation ids, its own first: reads only typed event envelope fields, never arbitrary tool payloads. */
export function antigravityConversationIds(stdout: string): string[] {
  const mainIds: string[] = []
  const subagentIds: string[] = []
  const seen = new Set<string>()
  for (const record of jsonLines(stdout)) {
    if (typeof record.event !== 'string' || record.event.length === 0) {
      continue
    }
    pushAntigravityId(record.conversation_id, mainIds, seen)
    if (isRecord(record.result)) {
      pushAntigravityId(record.result.conversation_id, mainIds, seen)
    }
    if (isRecord(record.subagent)) {
      pushAntigravityId(record.subagent.conversation_id, subagentIds, seen)
    }
    if (isRecord(record.step)) {
      pushAntigravityId(record.step.conversation_id, subagentIds, seen)
      if (isRecord(record.step.subagent)) {
        pushAntigravityId(record.step.subagent.conversation_id, subagentIds, seen)
      }
    }
  }
  return [...mainIds, ...subagentIds].slice(0, MAX_CONVERSATION_IDS)
}

function grokToolPath(text: string): string | null {
  try {
    const value: unknown = JSON.parse(text)
    if (value && typeof value === 'object' && 'path' in value && typeof value.path === 'string') {
      return value.path
    }
  } catch {
    // Not the image tool's JSON reply.
  }
  return null
}

/** Grok's streaming JSON reports the saved image's path in the image tool's completed update. */
export function grokImagePaths(stdout: string): string[] {
  const imageCalls = new Set<string>()
  const paths: string[] = []
  for (const record of jsonLines(stdout)) {
    if (record.type === 'tool_call' && record.toolName === 'image_gen') {
      imageCalls.add(String(record.toolCallId))
      continue
    }
    if (
      record.type !== 'tool_call_update' ||
      record.status !== 'completed' ||
      !imageCalls.has(String(record.toolCallId)) ||
      !Array.isArray(record.content)
    ) {
      continue
    }
    for (const entry of record.content) {
      const content: unknown = isRecord(entry) ? entry.content : null
      const path =
        isRecord(content) && content.type === 'text' && typeof content.text === 'string'
          ? grokToolPath(content.text)
          : null
      if (path) {
        paths.push(path)
      }
    }
  }
  return paths
}

function stringField(record: Record<string, unknown>, key: string): string {
  const value = record[key]
  if (typeof value === 'string') {
    return value
  }
  return isRecord(value) && typeof value.message === 'string' ? value.message : ''
}

/** Only error events' messages: usage events carry bare numbers like 401 or 429 tokens. */
export function agentErrorText(stdout: string): string {
  return jsonLines(stdout)
    .flatMap((record) => {
      if (record.type === 'error' || record.type === 'turn.failed' || record.event === 'error') {
        return [`${stringField(record, 'message')} ${stringField(record, 'error')}`]
      }
      // agy ends with one result event; anything but SUCCESS carries why.
      const result = record.event === 'result' ? record.result : null
      return isRecord(result) && result.status !== 'SUCCESS'
        ? [`${stringField(result, 'error')} ${stringField(result, 'response')}`]
        : []
    })
    .join('\n')
}

/** What the agent said back: Codex agent messages, Grok's streamed text, or agy's result. */
export function agentReplyText(stdout: string): string {
  return jsonLines(stdout)
    .map((record) => {
      if (record.type === 'text' && typeof record.data === 'string') {
        return record.data
      }
      if (record.event === 'result' && isRecord(record.result)) {
        return `${stringField(record.result, 'response')}\n`
      }
      const item = record.type === 'item.completed' ? record.item : null
      return isRecord(item) && item.type === 'agent_message' && typeof item.text === 'string'
        ? `${item.text}\n`
        : ''
    })
    .join('')
}

const USAGE_LIMIT =
  /usage limit|rate limit|quota|too many requests|\b429\b|credits? (exhausted|remaining)|out of credits/i
const SIGNED_OUT =
  /not logged in|not signed in|log ?in again|sign ?in again|please (log|sign) ?in|unauthori[sz]ed|\b401\b|authentication (failed|required)|invalid api key|token (expired|revoked)/i

/** Why a run that saved no image failed, from everything it printed. */
export function classifyAvatarAgentFailure(output: string): AvatarGenerationFailure {
  if (USAGE_LIMIT.test(output)) {
    return 'usage-limit'
  }
  if (SIGNED_OUT.test(output)) {
    return 'signed-out'
  }
  return 'failed'
}
