// Turn matching, ownership classification, and journal-position ordering for Antigravity reconciliation.

import { isAgentSessionContextClear } from '#shared/agent-session/conversation-context/agent-session-context-clear'
import type { AgentJournalCursor } from '#shared/agent-session/journal/agent-session-journal-identity'
import type { parseAgentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { compareAgentJournalItems } from '#shared/agent-session/journal/agent-session-journal-position'
import { AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION } from '#shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionHistoryJournal } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-journal-views'
import { StaleHistoryError } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up-batch'
import {
  matchesAntigravityAttachmentPromptText,
  matchesAntigravityPromptText,
  transcriptPromptCandidates,
  type AntigravityPromptMatchCache
} from './antigravity-transcript-prompt-digests'

export type DecodedAntigravityStep = {
  recordId: string
  role: 'user' | 'assistant'
  body: AgentJournalItemBody
  bodyDigest: string
  fullText: string
  boundedText: string
  /** Bounded unstripped raw text when stripping shrunk a >16 KiB user prompt, preserving pre-fix imported rows. */
  rawBoundedText?: string
  /** Bounded text without leading indentation, matching >16 KiB rows imported before indentation was kept. */
  trimmedBoundedText?: string
  /** True when leading Orca context blocks were stripped from this user step. */
  contextStripped?: true
  altFullText?: string
  observedAt?: number
  /** True when this assistant step followed a SYSTEM_MESSAGE wakeup and must not join the user's owner turn. */
  afterSystemMessage?: true
  /** True when agy threw this failed step away to try again. */
  discarded?: true
}

export type AntigravityAssistantText = {
  hasAssistText: boolean
  fullAssistDigest: string | null
  boundedAssistDigest: string | null
}

export type AntigravityTranscriptTurn = AntigravityAssistantText & {
  user: DecodedAntigravityStep | null
  assistants: DecodedAntigravityStep[]
  /** Set when agy discarded steps, which the turn's own text still counts: a chat that streamed them saved them. */
  discards?: { steps: readonly DecodedAntigravityStep[]; keptText: AntigravityAssistantText }
}

export type PositionedJournalItem = Pick<AgentJournalRenderItem, 'sequence' | 'sequenceIndex'>

export function positionOfJournalItem(item: PositionedJournalItem): PositionedJournalItem {
  return { sequence: item.sequence, sequenceIndex: item.sequenceIndex ?? 0 }
}

export function minJournalPosition(
  a: PositionedJournalItem,
  b: PositionedJournalItem
): PositionedJournalItem {
  return compareAgentJournalItems(a, b) <= 0 ? positionOfJournalItem(a) : positionOfJournalItem(b)
}

export function maxJournalPosition(
  a: PositionedJournalItem,
  b: PositionedJournalItem
): PositionedJournalItem {
  return compareAgentJournalItems(a, b) >= 0 ? positionOfJournalItem(a) : positionOfJournalItem(b)
}

export type AntigravityJournalTurn = {
  userItemId: string | null
  userTextDigest: string | null
  userTextLength: number
  /** The prompt as agy records its leading slash commands, when that differs from what Orca sent. */
  agyRecordedPrompt: { digest: string; length: number } | null
  userTextEmpty: boolean
  hasNonText: boolean
  importedOnly: boolean
  hasAssistText: boolean
  assistTextDigest: string | null
  startPosition: PositionedJournalItem
  endPosition: PositionedJournalItem
  turnItemIds: Set<string>
  /** Sent during another message's turn and never replied to: agy may not have recorded it yet. */
  unansweredSteer: boolean
  /** Output-less failed or interrupted native turn: agy may not have recorded it on disk. */
  unrecordedFailure?: boolean
  failedAttempt?: boolean
  /** Last position of each answer in this run of identical native retries. */
  recordedRetry?: {
    index: number
    answers?: ReadonlyMap<string, number>
    following?: AntigravityJournalTurn
  }
}

export function antigravityUserPromptsMatch(
  journalTurn: AntigravityJournalTurn,
  transcriptTurn: AntigravityTranscriptTurn,
  cache?: AntigravityPromptMatchCache
): boolean {
  if (cache?.budget?.exceeded) {
    return false
  }
  if (journalTurn.userItemId === null && transcriptTurn.user === null) {
    return true
  }
  if (journalTurn.userItemId === null || transcriptTurn.user === null) {
    return false
  }
  if (journalTurn.hasNonText && journalTurn.userTextEmpty) {
    // Attachment-only prompt in Orca; avoid false-positive rewind.
    return true
  }
  if (journalTurn.userTextDigest === null) {
    return false
  }
  let byTranscript = cache?.pairMatches.get(journalTurn)
  const hit = byTranscript?.get(transcriptTurn)
  if (hit !== undefined) {
    return hit
  }
  const prompts = [
    { digest: journalTurn.userTextDigest, length: journalTurn.userTextLength },
    ...(journalTurn.agyRecordedPrompt ? [journalTurn.agyRecordedPrompt] : [])
  ]
  const candidates = transcriptPromptCandidates(transcriptTurn, cache)
  const matched = prompts.some(({ digest, length }) =>
    candidates.some(
      (candidate) =>
        matchesAntigravityPromptText(candidate, digest, length, false, cache) ||
        (journalTurn.hasNonText &&
          matchesAntigravityAttachmentPromptText(candidate, digest, length, cache))
    )
  )
  if (cache && !cache.budget?.exceeded) {
    ;(
      byTranscript ??
      cache.pairMatches.set(journalTurn, (byTranscript = new WeakMap())).get(journalTurn)!
    ).set(transcriptTurn, matched)
  }
  return matched
}

export function antigravityAssistantsMatch(
  journalTurn: AntigravityJournalTurn,
  transcriptTurn: AntigravityTranscriptTurn
): boolean {
  const { discards } = transcriptTurn
  // An imported turn never streamed, so a discarded step it holds is drift.
  return (
    (discards !== undefined && assistantTextMatches(journalTurn, discards.keptText)) ||
    ((discards === undefined || !journalTurn.importedOnly) &&
      assistantTextMatches(journalTurn, transcriptTurn))
  )
}

function assistantTextMatches(
  journalTurn: AntigravityJournalTurn,
  transcriptTurn: AntigravityAssistantText
): boolean {
  return (
    journalTurn.hasAssistText === transcriptTurn.hasAssistText &&
    (!journalTurn.hasAssistText ||
      journalTurn.assistTextDigest === transcriptTurn.fullAssistDigest ||
      journalTurn.assistTextDigest === transcriptTurn.boundedAssistDigest)
  )
}

/**
 * Computes the kept turn prefix. Rewinds start at the first prompt mismatch or transcript
 * shortfall; assistant-text drift alone only backs up across a trailing imported-only
 * suffix and never sacrifices any native turn (settled or unsettled). Always check that suffix,
 * even when some leading prompts are already known to match.
 */
export function findAntigravityReconcileMatchedPrefix(
  journalTurns: readonly AntigravityJournalTurn[],
  transcriptTurns: readonly AntigravityTranscriptTurn[],
  matchedPrefix = 0,
  cache?: AntigravityPromptMatchCache
): number {
  const commonLength = Math.min(journalTurns.length, transcriptTurns.length)
  while (
    matchedPrefix < commonLength &&
    antigravityUserPromptsMatch(
      journalTurns[matchedPrefix]!,
      transcriptTurns[matchedPrefix]!,
      cache
    )
  ) {
    matchedPrefix++
  }
  let candidate = matchedPrefix
  let rewindTo = matchedPrefix
  while (candidate > 0) {
    const turn = journalTurns[candidate - 1]!
    if (!turn.importedOnly) {
      break
    }
    if (!antigravityAssistantsMatch(turn, transcriptTurns[candidate - 1]!)) {
      rewindTo = candidate - 1
    }
    candidate--
  }
  return rewindTo
}

/**
 * Confirms an at-rest rewind before tombstoning native turns: a real rewind diverges and stays
 * diverged, whereas a single-turn matcher miss lines up again on later turns at the same index.
 */
export function antigravityRewindIsConfirmed(
  journalTurns: readonly AntigravityJournalTurn[],
  transcriptTurns: readonly AntigravityTranscriptTurn[],
  matchedPrefix: number,
  cache?: AntigravityPromptMatchCache
): boolean {
  let hasNativeTail = false
  for (let index = matchedPrefix; index < journalTurns.length; index++) {
    if (!journalTurns[index]!.importedOnly) {
      hasNativeTail = true
      break
    }
  }
  if (!hasNativeTail) {
    return true
  }
  const commonLength = Math.min(journalTurns.length, transcriptTurns.length)
  for (let index = matchedPrefix + 1; index < commonLength; index++) {
    const journalTurn = journalTurns[index]!
    const transcriptTurn = transcriptTurns[index]!
    if (
      journalTurn.userItemId !== null &&
      (journalTurn.hasNonText && journalTurn.userTextEmpty
        ? transcriptTurn.user !== null &&
          journalTurn.hasAssistText &&
          antigravityAssistantsMatch(journalTurn, transcriptTurn)
        : antigravityUserPromptsMatch(journalTurn, transcriptTurn, cache))
    ) {
      return false
    }
  }
  return true
}

export function isContinuedOutsideDivider(body: AgentJournalItemBody): boolean {
  return (
    body.kind === 'status' &&
    (body.presentation === 'continued-outside' || body.presentation === 'continued-outside-rewound')
  )
}

export function isProtectedReconcileStatusRow(body: AgentJournalItemBody): boolean {
  return (
    isAgentSessionContextClear(body) ||
    (body.kind === 'status' &&
      (body.presentation === 'history-catch-up' ||
        body.presentation === AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION))
  )
}

export function classifyAntigravityTurnOwnership(
  turnId: string,
  parsedId: ReturnType<typeof parseAgentJournalItemKey>,
  namespacePrefix: string
): 'own' | 'foreign' | 'minted' {
  if (
    turnId.startsWith(namespacePrefix) ||
    (parsedId?.provider === 'legacy' &&
      parsedId.agent === 'antigravity' &&
      parsedId.recordId.startsWith(`turn-lifecycle:${namespacePrefix}`))
  ) {
    return 'own'
  }
  if (
    parsedId?.provider === 'legacy' &&
    parsedId.agent === 'antigravity' &&
    turnId.startsWith('m:')
  ) {
    return 'minted'
  }
  return 'foreign'
}

export function isForeignAntigravityMessage(
  parsedId: ReturnType<typeof parseAgentJournalItemKey>,
  sessionId: string,
  providerSessionId: string,
  namespacePrefix: string
): boolean {
  if (!parsedId || parsedId.provider === 'orca') {
    return false
  }
  if (parsedId.provider !== 'legacy' || parsedId.agent !== 'antigravity') {
    return true
  }
  const { recordId } = parsedId
  if (
    recordId.startsWith('item:p:') ||
    recordId.startsWith('frame:p:') ||
    recordId.startsWith('turn-lifecycle:p:')
  ) {
    const providerPart = recordId.slice(recordId.indexOf(':') + 1)
    return !providerPart.startsWith(namespacePrefix)
  }
  if (
    recordId.startsWith('item:m:') ||
    recordId.startsWith('frame:m:') ||
    recordId.startsWith('turn-lifecycle:m:')
  ) {
    return false
  }
  return parsedId.sessionId !== providerSessionId && parsedId.sessionId !== sessionId
}

/** Reads a consistent journal snapshot via optimistic cursor bracketing without holding `readInOrder`. */
export async function captureOptimisticJournalSnapshot<View>(
  history: StructuredAgentSessionHistoryJournal,
  read: (physicalCursor: AgentJournalCursor) => Promise<View>,
  signal: AbortSignal
): Promise<View & { physicalCursor: AgentJournalCursor }> {
  signal.throwIfAborted()
  const physicalCursor = await history.reads.physicalCursor(signal)
  signal.throwIfAborted()
  const view = await read(physicalCursor)
  signal.throwIfAborted()
  const after = await history.reads.physicalCursor(signal)
  if (physicalCursor.epoch !== after.epoch || physicalCursor.sequence !== after.sequence) {
    throw new StaleHistoryError()
  }
  return { ...view, physicalCursor }
}

/** Finds the latest rewound turn whose start position is at or before `item` in O(log T). */
export function findRewoundTurnGroup(
  sortedStarts: readonly { index: number; startPosition: PositionedJournalItem }[],
  item: PositionedJournalItem,
  fallbackIndex: number
): number {
  let low = 0
  let high = sortedStarts.length - 1
  let best = fallbackIndex
  while (low <= high) {
    const mid = (low + high) >>> 1
    if (compareAgentJournalItems(item, sortedStarts[mid]!.startPosition) >= 0) {
      best = sortedStarts[mid]!.index
      low = mid + 1
    } else {
      high = mid - 1
    }
  }
  return best
}
