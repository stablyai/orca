import { createHash } from 'node:crypto'
import { statSync } from 'node:fs'
import { prefetchedRolloutSize, rolloutHeadReadDeferred } from './codex-rollout-prefetch-scope'

import {
  AGENT_MODEL_MAX_LENGTH,
  AGENT_STATUS_TOOL_INPUT_MAX_LENGTH,
  AGENT_TYPE_MAX_LENGTH,
  normalizeOptionalField
} from '../../../agent-status/contracts/agent-status-field-normalization'
import type { AgentSubagentSnapshot } from '../../../agent-status/contracts/agent-status-subagent-snapshot'

import type { CodexOpenQuestion } from './codex-open-question'
import {
  readCodexSubagentIdentity,
  readsIdentity,
  type CodexSubagentIdentity
} from './codex-subagent-identity'
import { usableAgentChildLabel } from '../../../agent-status/presentation/agent-child-row-name'
import {
  agentChildWorkLiveness,
  type AgentChildWorkLiveness
} from '../../../agent-status/child-work/agent-status-child-work-liveness'

const CODEX_SUBAGENT_ID_MAX_LENGTH = 64

export type CodexSubagentRoster = Map<string, TrackedCodexSubagent>

export type TrackedCodexSubagent = {
  agentType?: string
  description?: string
  model?: string
  state: 'working' | 'waiting'
  startedAt: number
  lastWaitAt?: number
  questionDigest?: string
  /** Last hook-driven state and timestamp; older parent activity must not clear waiting. */
  hookState?: 'working' | 'waiting'
  hookStateAt?: number
  identityTranscriptPath?: string
  /** The path whose first line holds no identity, or `path:size` while that line is unwritten; retried only on change. */
  identityMissKey?: string
  /** A hook-supplied rollout still owed an identity read; polls retry it without a parent transcript. */
  identityPendingPath?: string
  identityRetryAt?: number
  /** The question this child's last hook asked, if any. */
  openQuestion?: CodexOpenQuestion
  /** Relay session whose own roster listed this child; only that session may retire it by omission. */
  reportedBy?: string
}

export function upsertCodexSubagent(
  roster: CodexSubagentRoster,
  id: string,
  fields: {
    agentType?: string
    description?: string
    model?: string
    state: 'working' | 'waiting'
    fromHook?: true
    newApproval?: boolean
    openQuestion?: CodexOpenQuestion
  },
  now: number
): void {
  const normalizedId = id.trim()
  if (normalizedId.length === 0 || normalizedId.length > CODEX_SUBAGENT_ID_MAX_LENGTH) {
    return
  }
  const agentType = normalizeOptionalField(fields.agentType, AGENT_TYPE_MAX_LENGTH)
  const description = normalizeOptionalField(fields.description, AGENT_STATUS_TOOL_INPUT_MAX_LENGTH)
  const model = normalizeOptionalField(fields.model, AGENT_MODEL_MAX_LENGTH)
  const questionDigest =
    fields.openQuestion && createHash('sha256').update(fields.openQuestion.callId).digest('hex')
  const existing = roster.get(normalizedId)
  if (existing) {
    existing.agentType = agentType ?? existing.agentType
    existing.description = description ?? existing.description
    existing.model = model ?? existing.model
    // A sibling may keep the aggregate waiting across this child's next question.
    const nextQuestion = questionDigest && questionDigest !== existing.questionDigest
    if (
      fields.fromHook &&
      fields.state === 'waiting' &&
      (existing.state !== 'waiting' || fields.newApproval || nextQuestion)
    ) {
      existing.lastWaitAt = Math.max(now, (existing.lastWaitAt ?? existing.startedAt) + 1)
    }
    existing.state = fields.state
    if (fields.fromHook) {
      existing.hookState = fields.state
      existing.hookStateAt = now
      existing.openQuestion = fields.openQuestion
      existing.questionDigest = questionDigest
    } else if (fields.state !== 'waiting') {
      existing.openQuestion = undefined
      existing.questionDigest = undefined
    }
    return
  }
  roster.set(normalizedId, {
    agentType,
    description,
    model,
    state: fields.state,
    startedAt: now,
    ...(fields.fromHook && fields.state === 'waiting' && { lastWaitAt: now }),
    ...(fields.fromHook
      ? {
          hookState: fields.state,
          hookStateAt: now,
          questionDigest,
          openQuestion: fields.openQuestion
        }
      : {})
  })
}

/** Upserts parent-transcript activity without letting an older record overwrite a child's waiting hook state. */
export function upsertCodexSubagentFromParentActivity(
  roster: CodexSubagentRoster,
  id: string,
  fields: { description?: string; occurredAt?: number },
  startedAt: number
): void {
  const existing = roster.get(id.trim())
  const preserveWaiting =
    existing?.state === 'waiting' &&
    existing.hookState === 'waiting' &&
    existing.hookStateAt !== undefined &&
    (fields.occurredAt === undefined || fields.occurredAt <= existing.hookStateAt)
  upsertCodexSubagent(
    roster,
    id,
    { description: fields.description, state: preserveWaiting ? 'waiting' : 'working' },
    startedAt
  )
}

export function finishCodexSubagent(roster: CodexSubagentRoster, id: string): void {
  roster.delete(id.trim())
}

const IDENTITY_IO_RETRY_MS = 5_000

/** The child owed a read of `transcriptPath`, or undefined when no read is due. */
export function identityReadTarget(
  roster: CodexSubagentRoster,
  id: string,
  transcriptPath: string | undefined
): TrackedCodexSubagent | undefined {
  const child = roster.get(id.trim())
  if (!child || !transcriptPath || child.identityTranscriptPath === transcriptPath) {
    return undefined
  }
  if (child.identityMissKey === transcriptPath) {
    return undefined
  }
  // A path the reader rejects is a settled miss, so no caller stats or retries it.
  if (!readsIdentity(transcriptPath)) {
    child.identityMissKey = transcriptPath
    return undefined
  }
  child.identityPendingPath = transcriptPath
  return (child.identityRetryAt ?? 0) > Date.now() ? undefined : child
}

export function applyIdentityRead(
  child: TrackedCodexSubagent,
  missKey: string,
  transcriptPath: string,
  identity: CodexSubagentIdentity
): boolean {
  if (identity === 'unreadable') {
    child.identityRetryAt = Date.now() + IDENTITY_IO_RETRY_MS
    return false
  }
  child.identityRetryAt = undefined
  if (identity === 'pending') {
    child.identityMissKey = missKey
    return false
  }
  child.identityPendingPath = undefined
  if (!identity) {
    // A complete first line without this child's metadata never changes.
    child.identityMissKey = transcriptPath
    return false
  }
  child.identityTranscriptPath = transcriptPath
  child.identityMissKey = undefined
  const previous = child.description
  child.description =
    normalizeOptionalField(identity.description, AGENT_STATUS_TOOL_INPUT_MAX_LENGTH) ??
    child.description
  return child.description !== previous
}

/** Whether a hook for this child would read its rollout header; `size` refines it once known. */
export function codexSubagentIdentityReadDue(
  roster: CodexSubagentRoster | undefined,
  id: string,
  transcriptPath: string,
  size?: number | null
): boolean {
  const child = roster?.get(id.trim())
  if (!child) {
    return true
  }
  return (
    child.identityTranscriptPath !== transcriptPath &&
    child.identityMissKey !== transcriptPath &&
    (child.identityRetryAt ?? 0) <= Date.now() &&
    (size === undefined || child.identityMissKey !== `${transcriptPath}:${size}`)
  )
}

/** Returns whether the child's name changed, so a poll that only recovered identity still publishes. */
export function enrichCodexSubagentIdentity(
  roster: CodexSubagentRoster,
  id: string,
  transcriptPath: string | undefined
): boolean {
  const child = identityReadTarget(roster, id, transcriptPath)
  // A head nobody prefetched stays pending for the poll's off-thread retry.
  if (!child || !transcriptPath || rolloutHeadReadDeferred(transcriptPath)) {
    return false
  }
  const missKey = `${transcriptPath}:${rolloutFileSize(transcriptPath)}`
  if (child.identityMissKey === missKey) {
    return false
  }
  return applyIdentityRead(
    child,
    missKey,
    transcriptPath,
    readCodexSubagentIdentity(transcriptPath, id.trim())
  )
}

/** Queue an unnamed child's own rollout for the bounded identity retries. */
export function queueCodexSubagentIdentity(
  roster: CodexSubagentRoster,
  id: string,
  transcriptPath: string
): void {
  const child = roster.get(id)
  if (
    child &&
    !usableAgentChildLabel(child.description) &&
    child.identityTranscriptPath !== transcriptPath &&
    child.identityMissKey !== transcriptPath
  ) {
    child.identityPendingPath = transcriptPath
  }
}

export function hasPendingCodexSubagentIdentity(roster: CodexSubagentRoster | undefined): boolean {
  return [...(roster?.values() ?? [])].some((child) => child.identityPendingPath !== undefined)
}

function rolloutFileSize(filePath: string): number | null {
  const prefetchedSize = prefetchedRolloutSize(filePath)
  if (prefetchedSize) {
    return prefetchedSize.size
  }
  try {
    return statSync(filePath).size
  } catch {
    return null
  }
}

/** Update only an existing child’s model, preserving lifecycle so late discovery cannot resurrect finished children. */
export function setCodexSubagentModel(
  roster: CodexSubagentRoster,
  id: string,
  model: string | undefined
): void {
  const normalizedModel = normalizeOptionalField(model, AGENT_MODEL_MAX_LENGTH)
  if (!normalizedModel) {
    return
  }
  const existing = roster.get(id.trim())
  if (!existing) {
    return
  }
  existing.model = normalizedModel
}

export function seedCodexSubagentRoster(
  roster: CodexSubagentRoster,
  snapshots: readonly AgentSubagentSnapshot[],
  reportedBy?: string
): void {
  for (const snapshot of snapshots) {
    if (snapshot.state !== 'working' && snapshot.state !== 'waiting') {
      continue
    }
    upsertCodexSubagent(
      roster,
      snapshot.id,
      {
        agentType: snapshot.agentType,
        description: snapshot.description,
        model: snapshot.model,
        state: snapshot.state
      },
      snapshot.startedAt
    )
    const tracked = roster.get(snapshot.id.trim())
    if (tracked) {
      tracked.lastWaitAt = snapshot.lastWaitAt ?? tracked.lastWaitAt
      tracked.questionDigest = snapshot.questionDigest
    }
    if (tracked && reportedBy) {
      tracked.reportedBy = reportedBy
    }
  }
}

export function codexRosterToSnapshots(
  roster: CodexSubagentRoster | undefined
): AgentSubagentSnapshot[] | undefined {
  if (!roster || roster.size === 0) {
    return undefined
  }
  const snapshots = Array.from(roster, ([id, tracked]) => ({
    id,
    agentType: tracked.agentType,
    description: tracked.description,
    model: tracked.model,
    state: tracked.state,
    startedAt: tracked.startedAt,
    ...(tracked.questionDigest && { questionDigest: tracked.questionDigest }),
    ...(tracked.lastWaitAt !== undefined && { lastWaitAt: tracked.lastWaitAt })
  }))
  snapshots.sort((a, b) => a.startedAt - b.startedAt || a.id.localeCompare(b.id, 'en'))
  return snapshots
}

/** Project spawned agent threads through the shared kind policy: waiting/working child evidence, never watch loops. */
export function codexRosterChildWorkLiveness(
  roster: CodexSubagentRoster | undefined
): AgentChildWorkLiveness {
  return agentChildWorkLiveness(
    roster
      ? Array.from(roster.values(), (tracked) => ({ kind: 'agent' as const, state: tracked.state }))
      : undefined
  )
}
