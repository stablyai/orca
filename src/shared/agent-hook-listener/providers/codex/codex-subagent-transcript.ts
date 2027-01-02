import {
  AGENT_MODEL_MAX_LENGTH,
  normalizeOptionalField
} from '../../../agent-status/contracts/agent-status-field-normalization'
import { readJsonlCursor, readTranscriptDirectory } from './codex-rollout-jsonl-cursor'
import { record, type JsonlCursor, type JsonRecord } from './codex-rollout-jsonl-format'
import {
  markParentReadDeferred,
  rolloutCursorReadDeferred,
  rolloutReadsPrefetched
} from './codex-rollout-prefetch-scope'
import {
  childTurnState,
  mergeCodexRolloutRateLimits,
  readChildModel,
  readCodexSubagentActivity,
  readTurnEnd,
  reconcileCodexTranscriptTurn,
  type CodexRolloutRateLimitsSnapshot,
  type CodexTranscriptTurn,
  type CodexTurnEnd
} from './codex-turn-transcript'
import {
  normalizedTranscriptPath,
  resolveChildTranscript,
  sameRollout
} from './codex-rollout-paths'
import {
  isCodexParentStatusTranscriptLine,
  isCodexStatusTranscriptLine
} from './codex-status-transcript-line'

import {
  reconcileCodexOpenQuestion,
  withCodexQuestionLines,
  type CodexOpenQuestion
} from './codex-open-question'
import { readApprovalsReviewer } from './codex-subagent-reviewer'
import type { CodexApprovalsReviewer } from './codex-subagent-reviewer'

import {
  keepCodexSubagentHidden,
  rememberInterruptedCodexSubagent,
  takeInterruptedCodexSubagent,
  type InterruptedCodexSubagent
} from './codex-interrupted-subagents'
import {
  finishCodexSubagent,
  queueCodexSubagentIdentity,
  setCodexSubagentModel,
  upsertCodexSubagentFromParentActivity,
  type CodexSubagentRoster
} from './codex-subagent-roster'

// Why: retire a child whose rollout stays unreadable this long, else a deleted/never-written file pins a phantom row forever.
const CHILD_UNREADABLE_GRACE_MS = 60_000
const MAX_TRACKED_TURN_ENDS = 16

export type TrackedTranscriptSubagent = JsonlCursor & {
  description?: string
  /** Retain the child’s own model across incremental reads; turn_context appears once per turn. */
  model?: string
  startedAt: number
  unresolvedSince?: number
  /** Re-messaged after an interrupt: its interrupted turn ends it, since send_message starts no new turn. */
  interrupted?: true
  /** When a resumed child's turn ended; for a grace it is still read, unshown, so a new turn shows it again. */
  hiddenSince?: number
}

type CodexTrackedTurnEnd = Omit<CodexTurnEnd, 'turnId'>

export type CodexSubagentTranscriptState = {
  parent: JsonlCursor
  rootTurn: CodexTranscriptTurn
  turnEnds: Map<string, CodexTrackedTurnEnd>
  rateLimits?: CodexRolloutRateLimitsSnapshot
  /** The question the root's last hook asked, if any. */
  openQuestion?: CodexOpenQuestion
  subagents: Map<string, TrackedTranscriptSubagent>
  /** Children retired by an interrupt, kept so a later message can show them working again. */
  interruptedSubagents: Map<string, InterruptedCodexSubagent>
  /** Incremental reviewer cursors for child rollouts, which must not replace the parent cursor. */
  reviewerCursorsByPath: Map<string, JsonlCursor>
  /** Reviewer ownership discovered from child rollouts, keyed by their bounded cursor paths. */
  reviewersByPath: Map<string, CodexApprovalsReviewer>
  /** Who resolves this turn's approvals in the parent rollout. */
  approvalsReviewer?: CodexApprovalsReviewer
  /** Latest unconsumed turn_context model seen in the parent rollout. */
  pendingTurnModel?: string
}

export function createCodexSubagentTranscriptState(): CodexSubagentTranscriptState {
  return {
    parent: { offset: 0, carry: '' },
    rootTurn: { interrupted: false },
    turnEnds: new Map(),
    subagents: new Map(),
    interruptedSubagents: new Map(),
    reviewerCursorsByPath: new Map(),
    reviewersByPath: new Map()
  }
}

export function consumeCodexFreshTurnModel(
  state: CodexSubagentTranscriptState | undefined
): string | undefined {
  if (!state || state.pendingTurnModel === undefined) {
    return undefined
  }
  const model = state.pendingTurnModel
  state.pendingTurnModel = undefined
  return model
}

export function codexTranscriptTurnEnd(
  state: CodexSubagentTranscriptState | undefined,
  turnId: string
): CodexTrackedTurnEnd | undefined {
  return state?.turnEnds.get(turnId)
}

export function hasTrackedCodexTranscriptSubagents(
  state: CodexSubagentTranscriptState | undefined
): boolean {
  // Hidden children only ride along on reads that happen anyway; they never keep the poll alive.
  for (const child of state?.subagents.values() ?? []) {
    if (child.hiddenSince === undefined) {
      return true
    }
  }
  return false
}

/** Resets per-session state when the parent rollout changes; undefined for an unusable path. */
function beginCodexTranscriptReconcile(
  state: CodexSubagentTranscriptState,
  roster: CodexSubagentRoster,
  transcriptPath: string | undefined
): { path: string; changed: boolean } | undefined {
  const normalizedPath = normalizedTranscriptPath(transcriptPath)
  if (!normalizedPath) {
    return undefined
  }
  if (sameRollout(state.parent.filePath, normalizedPath)) {
    return { path: normalizedPath, changed: false }
  }
  for (const id of state.subagents.keys()) {
    finishCodexSubagent(roster, id)
  }
  state.parent = { filePath: normalizedPath, offset: 0, carry: '' }
  state.rootTurn = { interrupted: false }
  state.turnEnds.clear()
  state.rateLimits = undefined
  state.openQuestion = undefined
  state.subagents.clear()
  state.interruptedSubagents.clear()
  state.reviewerCursorsByPath.clear()
  state.reviewersByPath.clear()
  // Why: a different rollout is a different session, so its predecessor's reviewer is void.
  state.approvalsReviewer = undefined
  state.pendingTurnModel = undefined
  return { path: normalizedPath, changed: true }
}

export function applyCodexParentTranscript(
  state: CodexSubagentTranscriptState,
  roster: CodexSubagentRoster,
  parentRecords: JsonRecord[] | undefined
): boolean {
  let changed = parentRecords === undefined && state.approvalsReviewer !== undefined
  if (changed) {
    // The next readable alias must recover the reviewer even if no lines were appended.
    state.parent = { filePath: state.parent.filePath, offset: 0, carry: '' }
  }
  reconcileCodexTranscriptTurn(state.rootTurn, parentRecords ?? [])
  reconcileCodexOpenQuestion(state.openQuestion, parentRecords ?? [])
  // A stale reviewer must never turn an unreadable rollout into a hidden prompt.
  state.approvalsReviewer =
    parentRecords === undefined
      ? undefined
      : (readApprovalsReviewer(parentRecords) ?? state.approvalsReviewer)
  const turnModel =
    parentRecords !== undefined
      ? normalizeOptionalField(readChildModel(parentRecords), AGENT_MODEL_MAX_LENGTH)
      : undefined
  if (turnModel !== undefined) {
    state.pendingTurnModel = turnModel
  }
  // Hook-only and restored children may predate the bounded parent transcript read.
  for (const [id, child] of roster) {
    if (!state.subagents.has(id)) {
      state.subagents.set(id, { offset: 0, carry: '', startedAt: child.startedAt })
    }
  }
  for (const recordValue of parentRecords ?? []) {
    const nextRateLimits = mergeCodexRolloutRateLimits(state.rateLimits, recordValue)
    if (nextRateLimits !== state.rateLimits) {
      state.rateLimits = nextRateLimits
      continue
    }
    if (recordValue.type === 'event_msg' && record(recordValue.payload)?.type === 'token_count') {
      continue
    }
    changed = true
    const turnEnd = readTurnEnd(recordValue, state.rateLimits)
    if (turnEnd) {
      const { turnId, ...tracked } = turnEnd
      state.turnEnds.delete(turnId)
      state.turnEnds.set(turnId, tracked)
      const oldest = state.turnEnds.keys().next()
      if (state.turnEnds.size > MAX_TRACKED_TURN_ENDS && !oldest.done) {
        state.turnEnds.delete(oldest.value)
      }
      continue
    }
    const activity = readCodexSubagentActivity(recordValue)
    if (!activity) {
      continue
    }
    const tracked = state.subagents.get(activity.id)
    if (activity.kind === 'interrupted') {
      finishCodexSubagent(roster, activity.id)
      state.subagents.delete(activity.id)
      if (tracked) {
        rememberInterruptedCodexSubagent(state, activity.id, tracked)
      }
      continue
    }
    const resumed = takeInterruptedCodexSubagent(state, activity.id, activity.startedAt)
    // Why: hooks already announce children, and a resume's bounded reread must not re-add finished
    // ones, so items only re-add a child this session saw interrupted.
    if (activity.fromItem && !resumed) {
      continue
    }
    const next: TrackedTranscriptSubagent = resumed ??
      tracked ?? { offset: 0, carry: '', startedAt: activity.startedAt }
    next.description = activity.description ?? next.description
    state.subagents.set(activity.id, next)
    upsertCodexSubagentFromParentActivity(
      roster,
      activity.id,
      { description: next.description, occurredAt: activity.occurredAt },
      next.startedAt
    )
  }
  return changed
}

function settleCodexSubagentQuestion(
  roster: CodexSubagentRoster,
  id: string,
  records: readonly JsonRecord[]
): void {
  const child = roster.get(id)
  reconcileCodexOpenQuestion(child?.openQuestion, records)
  if (child?.openQuestion?.over && child.state === 'waiting') {
    child.state = 'working'
    child.openQuestion = undefined
  }
}

/** `deferred` skips a child whose rollout was not read this pass. */
type ChildTranscriptReader = (
  id: string,
  tracked: TrackedTranscriptSubagent
) => JsonRecord[] | undefined | 'deferred'

export function applyCodexChildTranscripts(
  state: CodexSubagentTranscriptState,
  roster: CodexSubagentRoster,
  readChild: ChildTranscriptReader
): boolean {
  let changed = false
  const now = Date.now()
  for (const [id, tracked] of state.subagents) {
    const records = readChild(id, tracked)
    if (
      records === 'deferred' ||
      keepCodexSubagentHidden(state, roster, id, tracked, records, now)
    ) {
      continue
    }
    changed ||= Boolean(records?.length)
    if (!records) {
      // Why: a rollout that never appears (or is deleted) has no completion event, so time-box it instead of leaking a working row.
      tracked.filePath = undefined
      tracked.unresolvedSince ??= now
      if (now - tracked.unresolvedSince <= CHILD_UNREADABLE_GRACE_MS) {
        continue
      }
    } else {
      tracked.unresolvedSince = undefined
      // A missed or early hook read must not leave the child unnamed; the poll's bounded retries read it.
      if (tracked.filePath) {
        queueCodexSubagentIdentity(roster, id, tracked.filePath)
      }
      tracked.model = readChildModel(records) ?? tracked.model
      // Reapply each poll because parent activity can rebuild the child row and erase its discovered model.
      setCodexSubagentModel(roster, id, tracked.model)
      settleCodexSubagentQuestion(roster, id, records)
      if (childTurnState(records, tracked.interrupted) !== 'ended') {
        continue
      }
    }
    changed = true
    finishCodexSubagent(roster, id)
    if (records && tracked.interrupted) {
      tracked.hiddenSince = now
      continue
    }
    state.subagents.delete(id)
    if (tracked.interrupted) {
      rememberInterruptedCodexSubagent(state, id, tracked)
    }
  }
  return changed
}

export function reconcileCodexSubagentTranscript(
  state: CodexSubagentTranscriptState,
  roster: CodexSubagentRoster,
  transcriptPath: string | undefined
): boolean {
  const begun = beginCodexTranscriptReconcile(state, roster, transcriptPath)
  if (!begun) {
    return false
  }
  state.parent.filePath = begun.path
  let changed = begun.changed
  if (rolloutCursorReadDeferred(state.parent)) {
    markParentReadDeferred()
  } else {
    const parentRecords = readJsonlCursor(
      state.parent,
      withCodexQuestionLines(isCodexParentStatusTranscriptLine, state.openQuestion)
    )
    changed = applyCodexParentTranscript(state, roster, parentRecords) || changed
  }
  const entriesByDirectory = new Map<string, string[]>()
  const entriesFor = (directory: string): string[] => {
    let entries = entriesByDirectory.get(directory)
    if (!entries) {
      entries = readTranscriptDirectory(directory)
      entriesByDirectory.set(directory, entries)
    }
    return entries
  }
  changed =
    applyCodexChildTranscripts(state, roster, (id, tracked) => {
      if (!tracked.filePath && rolloutReadsPrefetched()) {
        return 'deferred'
      }
      tracked.filePath ??= resolveChildTranscript(begun.path, id, tracked.startedAt, entriesFor)
      return rolloutCursorReadDeferred(tracked)
        ? 'deferred'
        : readJsonlCursor(
            tracked,
            withCodexQuestionLines(isCodexStatusTranscriptLine, roster.get(id)?.openQuestion)
          )
    }) || changed
  return changed
}
