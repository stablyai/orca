// Hashes with node:crypto, so keep this out of agent-hook-relay.ts, which the renderer loads.
import { createHash } from 'node:crypto'
import {
  AGENT_SUBAGENT_ID_MAX_LENGTH,
  type AgentSubagentSnapshot
} from '../../agent-status/contracts/agent-status-subagent-snapshot'
import type { ParsedAgentStatusPayload } from '../../agent-status/contracts/agent-status-types'

/** Mark fields shed to fit a frame so receivers distinguish truncation from clearing; rosters include a digest. */
export const AGENT_HOOK_SHED_FIELDS_KEY = 'shedFields' as const
const CHILD_STATUS_PREFIX = 'subagents:child:'
const AGENT_HOOK_SHED_SUBAGENTS_DIGEST_PREFIX = 'subagents:sha256:'

function subagentRosterDigest(subagents: readonly AgentSubagentSnapshot[]): string {
  const stableRoster = subagents.map(
    ({ id, state, startedAt, agentType, model, description, lastWaitAt, questionDigest }) => [
      id,
      state,
      startedAt,
      agentType ?? null,
      model ?? null,
      description ?? null,
      ...(lastWaitAt === undefined ? [] : [lastWaitAt]),
      ...(questionDigest ? [questionDigest] : [])
    ]
  )
  return createHash('sha256').update(JSON.stringify(stableRoster)).digest('base64url')
}

/** Carries the dropped roster identity without carrying its full rows. */
export function createShedSubagentsField(
  subagents: readonly AgentSubagentSnapshot[],
  childId?: string
): string {
  // A sibling can keep the pane waiting while this child asks or resumes.
  const child = childId && subagents.find((entry) => entry.id === childId)
  if (child && (child.state === 'waiting' || child.state === 'working')) {
    return `${CHILD_STATUS_PREFIX}${child.state}:${child.startedAt}:${child.lastWaitAt ?? ''}`
  }
  return `${AGENT_HOOK_SHED_SUBAGENTS_DIGEST_PREFIX}${subagentRosterDigest(subagents)}`
}

/** Shedding and its marker shipped together, so an unmarked envelope's absent roster is empty. */
export function hasShedSubagentsField(shedFields: unknown): boolean {
  return (
    Array.isArray(shedFields) &&
    shedFields.some(
      (field) =>
        typeof field === 'string' &&
        (field.startsWith(CHILD_STATUS_PREFIX) ||
          field.startsWith(AGENT_HOOK_SHED_SUBAGENTS_DIGEST_PREFIX))
    )
  )
}

function hasMatchingShedSubagentsField(
  shedFields: readonly unknown[],
  previous: ParsedAgentStatusPayload
): boolean {
  if (!previous.subagents) {
    return false
  }
  const expected = createShedSubagentsField(previous.subagents)
  return shedFields.some((field) => field === expected)
}

function hasMatchingTurnIdentity(
  payload: ParsedAgentStatusPayload,
  previous: ParsedAgentStatusPayload
): boolean {
  return (
    payload.prompt === previous.prompt &&
    payload.agentType === previous.agentType &&
    payload.model === previous.model
  )
}

function readShedChild(shed: readonly unknown[], id: string): AgentSubagentSnapshot | undefined {
  const marker = shed.find(
    (field) => typeof field === 'string' && field.startsWith(CHILD_STATUS_PREFIX)
  )
  if (typeof marker !== 'string' || !id || id.length > AGENT_SUBAGENT_ID_MAX_LENGTH) {
    return undefined
  }
  const parts = /^(working|waiting):(\d{1,16}):(\d{0,16})$/.exec(
    marker.slice(CHILD_STATUS_PREFIX.length)
  )
  if (!parts) {
    return undefined
  }
  const startedAt = Number(parts[2])
  const lastWaitAt = parts[3] ? Number(parts[3]) : undefined
  return Number.isSafeInteger(startedAt) &&
    (lastWaitAt === undefined || (Number.isSafeInteger(lastWaitAt) && lastWaitAt >= startedAt))
    ? { id, state: parts[1] === 'working' ? 'working' : 'waiting', startedAt, lastWaitAt }
    : undefined
}

/** Restore a shed roster only with matching digest and turn identity or live children could disappear and permit hibernation. Never restore prose from a prior turn. */
export function restoreShedStatusFields(
  payload: ParsedAgentStatusPayload,
  shedFields: unknown,
  previous: ParsedAgentStatusPayload | undefined,
  childId?: string
): ParsedAgentStatusPayload {
  if (payload.subagents || !Array.isArray(shedFields) || shedFields.length === 0) {
    return payload
  }
  if (childId && payload.agentType === 'codex' && payload.state !== 'done') {
    const child = readShedChild(shedFields, childId.trim())
    if (child && (child.state === 'working' || payload.state === 'waiting')) {
      return { ...payload, subagents: [child] }
    }
  }
  const subagents =
    previous &&
    hasMatchingTurnIdentity(payload, previous) &&
    hasMatchingShedSubagentsField(shedFields, previous)
      ? previous.subagents
      : undefined
  if (subagents === undefined) {
    return payload
  }
  return {
    ...payload,
    subagents
  }
}
