import type { AgentJournalStatusItemFields } from '../../shared/agent-session/journal/agent-journal-status-item-fields'
import type { parseAgentJournalItemKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { isAntigravityMissingPlanModelError } from '../acp/acp-dialects/antigravity-executor-error'
import { journalLifecycleItemMutation } from '../native-chat/agent-session-journal/writing/journal-lifecycle-mutation'
import { spellProviderTimelineKey } from '../native-chat/agent-session-timeline/provider-timeline-identity'
import type { HistoryCatchUpBatchEntry } from '../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up'
import { matchesAntigravityExecution } from './antigravity-transcript-execution'
import { digestAntigravityText } from './antigravity-transcript-prompt-digests'
import type { CompactRootJournalItem } from './antigravity-transcript-journal-turns'
import {
  antigravityRewindIsConfirmed,
  findAntigravityReconcileMatchedPrefix,
  type AntigravityJournalTurn as Turn,
  type AntigravityTranscriptTurn as Recorded
} from './antigravity-transcript-turn-matching'

export type RetryRevision = Required<HistoryCatchUpBatchEntry>
type Retry = NonNullable<AgentJournalStatusItemFields['antigravityRetry']>
export type ModelRefusal = {
  retry?: Retry
  link(retry: Retry): RetryRevision
}

export class AntigravityModelFailures {
  private readonly refusals = new Map<string, ModelRefusal>()
  private readonly prefix: string

  constructor(providerSessionId: string) {
    const key = spellProviderTimelineKey(
      providerSessionId,
      { source: 'provider', value: 'turn-failure:' },
      providerSessionId
    )
    this.prefix = `item:${key}`
  }

  record(
    item: AgentJournalRenderItem,
    identity: ReturnType<typeof parseAgentJournalItemKey>
  ): void {
    const { body, turnScope } = item
    if (
      body.kind !== 'status' ||
      body.tone !== 'error' ||
      turnScope?.kind !== 'turn' ||
      identity?.provider !== 'legacy' ||
      identity.agent !== 'antigravity' ||
      !identity.recordId.startsWith(this.prefix) ||
      !isAntigravityMissingPlanModelError(body.text)
    ) {
      return
    }
    this.refusals.set(turnScope.turnItemId, {
      retry: body.antigravityRetry,
      link: (antigravityRetry) => ({
        mutation: journalLifecycleItemMutation({ ...item, turnScope }, identity, {
          ...body,
          antigravityRetry
        }),
        expected: { canonicalItemId: item.itemId, revision: item.revision }
      })
    })
  }

  attach(
    turns: Turn[],
    byUser: ReadonlyMap<string, Extract<CompactRootJournalItem, { kind: 'turn' }>>
  ): void {
    const turn = turns[0]
    const row = turn?.userItemId && byUser.get(turn.userItemId)
    if (
      turn &&
      row &&
      row.ownership === 'own' &&
      row.completion?.outcome === 'failure' &&
      turn.turnItemIds.size === 1 &&
      turn.turnItemIds.has(row.itemId) &&
      !turn.hasAssistText &&
      !turn.unansweredSteer
    ) {
      turn.refusal = this.refusals.get(row.itemId)
    }
  }
}

type MatchSteers = (rows: readonly Turn[], transcript: readonly Recorded[]) => RetryMatch
export type RetryMatch = {
  journalTurns: readonly Turn[]
  matchedPrefix: number
  importFrom?: number
}

function pair(failed: Turn, success: Turn): Turn {
  return {
    ...success,
    turnItemIds: new Set([...failed.turnItemIds, ...success.turnItemIds]),
    startPosition: failed.startPosition
  }
}

// A late retry step occupies a slot that would otherwise be imported. Keep the native tool rows.
function matchReplayedRetry(
  rows: readonly Turn[],
  transcript: readonly Recorded[],
  prior: Retry,
  refusal: ModelRefusal,
  match: MatchSteers
): RetryMatch {
  const first = rows[0]!
  const second = rows[1]!
  const reply = prior.replayedReplyDigest
  const replayed = {
    ...second,
    replayedRetry: true,
    hasAssistText: !!reply,
    assistTextDigest: reply ?? null
  }
  const result = match([first, replayed, ...rows.slice(2)], transcript)
  const step = transcript[1]
  if (
    result.matchedPrefix !== 1 ||
    !step?.user ||
    (digestAntigravityText(step.user.recordId) !== prior.stepDigest &&
      !matchesAntigravityExecution(second, step)) ||
    findAntigravityReconcileMatchedPrefix([first, second], transcript) !== 2 ||
    !antigravityRewindIsConfirmed(result.journalTurns, transcript, 1)
  ) {
    return result
  }
  // Answer drift at the same step never deletes the native tool calls.
  const retryRevision = refusal.link({
    ...prior,
    stepDigest: digestAntigravityText(step.user.recordId),
    replayedReplyDigest: step.fullAssistDigest
  })
  return {
    journalTurns: [first, { ...second, retryRevision }, ...result.journalTurns.slice(2)],
    matchedPrefix: 2
  }
}

function isRecordedRetry(success: Turn, current: Recorded, next: Recorded, prior: Retry): boolean {
  if (!current.user || !next.user) {
    return false
  }
  if (prior.stepDigest === digestAntigravityText(next.user.recordId)) {
    return true
  }
  if (
    matchesAntigravityExecution(success, next) &&
    !matchesAntigravityExecution(success, current)
  ) {
    return true
  }
  // Some rewritten transcripts keep the initial request number but drop all dates.
  return (
    !current.hasAssistText &&
    prior.stepDigest === digestAntigravityText(current.user.recordId) &&
    current.user.observedAt === undefined &&
    next.user.observedAt === undefined &&
    next.assistants.every((step) => step.observedAt === undefined)
  )
}

export function matchOpeningRetry(
  rows: readonly Turn[],
  transcript: readonly Recorded[],
  samePrompt: (a: Turn, b: Turn) => boolean,
  match: MatchSteers
): RetryMatch {
  const [failed, success] = rows
  const refusal = failed?.refusal
  const current = transcript[0]
  if (
    !failed ||
    !refusal ||
    !current?.user ||
    !success?.userItemId ||
    success.nativeCompletion?.outcome !== 'success' ||
    success.hasNonText ||
    success.userTextEmpty ||
    !success.assistTextDigest ||
    !samePrompt(failed, success)
  ) {
    return match(rows, transcript)
  }

  const prior = refusal.retry
  if (!prior) {
    const original = match(rows, transcript)
    // Only rescue the sole turn the ordinary matcher would remove.
    if (
      rows.length !== 2 ||
      original.journalTurns !== rows ||
      original.matchedPrefix !== 1 ||
      success.assistTextDigest !== current.fullAssistDigest ||
      !matchesAntigravityExecution(success, current)
    ) {
      return original
    }
    const retry = pair(failed, success)
    retry.retryRevision = refusal.link({
      userItemId: success.userItemId,
      stepDigest: digestAntigravityText(current.user.recordId)
    })
    return { journalTurns: [retry], matchedPrefix: 1 }
  }
  if (prior.userItemId !== success.userItemId) {
    return match(rows, transcript)
  }
  if (prior.replayedReplyDigest !== undefined) {
    return matchReplayedRetry(rows, transcript, prior, refusal, match)
  }

  // Keep the same comparison position across cold reopens, even if agy stops writing dates.
  const paired = pair(failed, success)
  const result = match([paired, ...rows.slice(2)], transcript)
  const next = transcript[1]
  if (
    result.matchedPrefix !== 1 ||
    !next?.user ||
    success.assistTextDigest !== next.fullAssistDigest ||
    !isRecordedRetry(success, current, next, prior) ||
    findAntigravityReconcileMatchedPrefix([failed, success], transcript) !== 2 ||
    !antigravityRewindIsConfirmed(result.journalTurns, transcript, 1)
  ) {
    return result
  }
  // Skip the duplicate import without shifting the rewind boundary.
  paired.retryRevision = refusal.link({
    userItemId: success.userItemId,
    stepDigest: digestAntigravityText(next.user.recordId),
    replayedReplyDigest: next.fullAssistDigest
  })
  return { ...result, importFrom: 2 }
}
