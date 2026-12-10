import { agentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { AgentSessionOptionsReplacement } from '../../../../shared/agent-session/options/protocol/agent-session-options-replacement'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  isChatModelFallback,
  sameChatModelFallback,
  type ChatModelFallback
} from '../../../../shared/agent-session/options/model-fallback/chat-model-fallback'
import type { AgentSessionModelOption } from '../../../../shared/agent-session/options/model-catalog/agent-session-model-option'

export function replaceAgentSessionRecordOptions(
  record: AgentSessionRecord,
  replacement: AgentSessionOptionsReplacement
): AgentSessionRecord {
  const { lease } = record
  // At rest the host is the only writer: a pick is intent the next start replays.
  const atRest = lease.claimStatus === 'released' && lease.ownerProcess === null
  if (lease.runtimeFence !== replacement.fence || (lease.claimStatus !== 'live' && !atRest)) {
    throw agentSessionRefusalError('agent_session_ownership_unknown', { reason: 'leaseMoved' })
  }
  return 'options' in replacement
    ? { ...record, options: { ...replacement.options }, updatedAt: replacement.now }
    : { ...record, permissionMode: replacement.permissionMode, updatedAt: replacement.now }
}

export type AtRestAgentSessionOptionsReplacement = AgentSessionOptionsReplacement & {
  expectedUpdatedAt: number
  expectedOptions: Readonly<Record<string, string>>
}

export function shallowOptionsEqual(
  left: Readonly<Record<string, string>>,
  right: Readonly<Record<string, string>>
): boolean {
  const keys = Object.keys(left)
  return keys.length === Object.keys(right).length && keys.every((k) => left[k] === right[k])
}

export function replaceAtRestAgentSessionOptionsBatch(
  records: Map<string, AgentSessionRecord>,
  replacements: readonly AtRestAgentSessionOptionsReplacement[]
): string[] {
  const updated: string[] = []
  for (const entry of replacements) {
    const record = records.get(entry.sessionId)
    if (
      !record ||
      record.updatedAt !== entry.expectedUpdatedAt ||
      record.lease.runtimeFence !== entry.fence ||
      record.lease.claimStatus !== 'released' ||
      record.lease.ownerProcess !== null ||
      !shallowOptionsEqual(record.options ?? {}, entry.expectedOptions)
    ) {
      continue
    }
    records.set(entry.sessionId, replaceAgentSessionRecordOptions(record, entry))
    updated.push(entry.sessionId)
  }
  return updated
}

/** Saved catalog only; missing model evidence permits options without starting discovery. */
export type AgentSessionAdmissionModels = readonly AgentSessionModelOption[] | undefined

export type AgentSessionOptionPick = {
  sessionId: string
  fence: number
  key: string
  value: string
  models: AgentSessionAdmissionModels
  now: number
}

export function pickAgentSessionOption(
  record: AgentSessionRecord,
  { key, value, models: _models, ...at }: AgentSessionOptionPick
): AgentSessionRecord {
  const picked = replaceAgentSessionRecordOptions(record, {
    ...at,
    options: { ...record.options, [key]: value }
  })
  if (key !== 'model') {
    return picked
  }
  // A model pick is the person's choice: it ends any fallback Orca made, and reads as a change
  // even within the millisecond of the last one.
  const { modelFallback: _fallback, ...rest } = picked
  return { ...rest, updatedAt: Math.max(picked.updatedAt, record.updatedAt + 1) }
}

/** Fill only missing options for the still-current model; explicit picks always win. */
export type AgentSessionRanOptions = {
  sessionId: string
  fence: number
  model: string
  options: Readonly<Record<string, string>>
  models: AgentSessionAdmissionModels
  now: number
}

export function recordAgentSessionRanOptions(
  record: AgentSessionRecord,
  { model, options, models: _models, ...at }: AgentSessionRanOptions
): AgentSessionRecord {
  const saved = record.options ?? {}
  // These run options cannot follow a concurrent model change.
  if (saved.model !== undefined && saved.model !== model) {
    return record
  }
  const added = Object.entries({ ...options, model }).filter(
    ([key]) => key !== 'interactionMode' && saved[key] === undefined
  )
  return added.length === 0
    ? record
    : replaceAgentSessionRecordOptions(record, {
        ...at,
        options: { ...Object.fromEntries(added), ...saved }
      })
}

export type AgentSessionModelFallbackCommand =
  | { kind: 'model-fallback'; fallback: ChatModelFallback; unchangedSince: number; now: number }
  | { kind: 'model-fallback-end'; fallback: ChatModelFallback; now: number }

/** Begins Orca's move off the chat's model at a usage limit (`options` keeps the pick), or ends
 *  that one move. Null, and no change: the chat changed since `unchangedSince`, so a pick made in
 *  between stands; or the move to end is not the one the chat holds. */
export function markAgentSessionModelFallback(
  record: AgentSessionRecord,
  command: AgentSessionModelFallbackCommand
): AgentSessionRecord | null {
  const { fallback, now } = command
  if (command.kind === 'model-fallback') {
    return record.updatedAt === command.unchangedSince && record.options?.model === fallback.from
      ? { ...record, modelFallback: fallback, updatedAt: now }
      : null
  }
  const { modelFallback: current, ...rest } = record
  return isChatModelFallback(current) && sameChatModelFallback(current, fallback)
    ? { ...rest, updatedAt: now }
    : null
}

/** A model-fallback record command's outcome: the marked record, or null and the record as it was. */
export function modelFallbackCommandResult(
  record: AgentSessionRecord,
  command: AgentSessionModelFallbackCommand
): { record: AgentSessionRecord; result: AgentSessionRecord | null } {
  const marked = markAgentSessionModelFallback(record, command)
  return { record: marked ?? record, result: marked }
}
