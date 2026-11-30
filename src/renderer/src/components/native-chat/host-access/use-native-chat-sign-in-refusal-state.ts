import { useMemo, useState } from 'react'
import type { AgentSessionUnavailable } from '../../../../../shared/agent-session/failures/agent-session-availability'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  resolveLatestUnresolvedSignInFailureRow,
  resolveReturnedCardRefusal,
  type ReturnedCardRefusalWatermark
} from '../../../../../shared/native-chat/sign-in/native-chat-sign-in-state'
import type { useStructuredNativeChatSubmitReveal } from '../pane/actions/use-structured-native-chat-submit-reveal'
import type { useNativeChatProvisionalLaunch } from './use-native-chat-provisional-launch'

export type NativeChatSignInRefusalState = {
  /** Changes on every new refusal or chat scope change so neutral unconfirmed state resets cleanly. */
  refusalResetKey: string
  /** Advances only when a genuinely new refusal occurs after initial mount (live-region trigger). */
  refusalAnnouncementId: number
  /** Active sign-in diagnostic text (unsanitized; sanitized once inside `NativeChatSignInCard`). */
  diagnostic: string | undefined
  /** True when any unresolved sign-in refusal exists (launch, queue head, transcript row, or availability). */
  hasActiveSignInRefusal: boolean
}

type RefusalTracker = {
  scopeKey: string
  watermarks: ReadonlyMap<string, ReturnedCardRefusalWatermark>
  prevHeadPending: ReadonlyMap<string, string | null>
  prevLaunchFailure: unknown
  prevLaunchStarting: boolean
  launchFailureSeq: number
  lastToken: string
  announcementId: number
  hasActiveSignInRefusal: boolean
}

type RefusalSnapshot = {
  scopeKey: string
  launchLifecycle: string | null
  launchFailure: unknown
  launchFailureReason: string
  launchStarting: boolean
  headCardId: string | null
  headCardReturned: boolean
  headPending: string | null
  submissions: readonly AgentJournalSubmission[]
  rowToken: string
  availToken: string
}

function advanceRefusalTracker(prev: RefusalTracker | null, snap: RefusalSnapshot): RefusalTracker {
  const sameScope = prev !== null && prev.scopeKey === snap.scopeKey
  const baseWatermarks = sameScope
    ? prev.watermarks
    : new Map<string, ReturnedCardRefusalWatermark>()
  const basePending = sameScope ? prev.prevHeadPending : new Map<string, string | null>()
  let launchFailureSeq = sameScope ? prev.launchFailureSeq : 0
  let watermarks = baseWatermarks
  let prevHeadPending = basePending

  // Track failed provisional launches by BOTH failure object identity AND starting true->false.
  if (
    sameScope &&
    snap.launchLifecycle === 'failed' &&
    (snap.launchFailure !== prev.prevLaunchFailure ||
      (prev.prevLaunchStarting && !snap.launchStarting))
  ) {
    launchFailureSeq += 1
  }

  let queueToken = ''
  if (snap.headCardId !== null) {
    const prevPending = basePending.get(snap.headCardId) ?? null
    if (prevPending !== snap.headPending) {
      const nextPending = new Map(basePending)
      nextPending.set(snap.headCardId, snap.headPending)
      prevHeadPending = nextPending
    }
    if (snap.headCardReturned) {
      const justReturnedFromLocalSend = prevPending === 'send' && snap.headPending === null
      const priorWatermark = baseWatermarks.get(snap.headCardId)
      const resolved = resolveReturnedCardRefusal(
        snap.headCardId,
        snap.submissions,
        priorWatermark,
        justReturnedFromLocalSend
      )
      if (
        !priorWatermark ||
        priorWatermark.submittedSequence !== resolved.watermark.submittedSequence ||
        priorWatermark.submittedAt !== resolved.watermark.submittedAt ||
        priorWatermark.resolvedAt !== resolved.watermark.resolvedAt ||
        priorWatermark.clientMessageId !== resolved.watermark.clientMessageId ||
        priorWatermark.localSendEdge !== resolved.watermark.localSendEdge
      ) {
        const nextWatermarks = new Map(baseWatermarks)
        nextWatermarks.set(snap.headCardId, resolved.watermark)
        watermarks = nextWatermarks
      }
      queueToken = resolved.token
    }
  }

  const launchToken =
    snap.launchLifecycle === 'failed'
      ? `launch:${launchFailureSeq}:${snap.launchFailureReason}`
      : ''
  const hasActiveSignInRefusal = Boolean(
    launchToken || queueToken || snap.rowToken || snap.availToken
  )
  const compositeToken = hasActiveSignInRefusal
    ? `${snap.scopeKey}|${launchToken}|${queueToken}|${snap.rowToken}|${snap.availToken}`
    : `${snap.scopeKey}|none`

  // Advance announcement id ONLY when a new refusal arrives AFTER initial mount (never on remount).
  const announcementId =
    !sameScope || prev.lastToken === compositeToken
      ? sameScope
        ? prev.announcementId
        : 0
      : hasActiveSignInRefusal
        ? prev.announcementId + 1
        : prev.announcementId

  if (
    sameScope &&
    watermarks === prev.watermarks &&
    prevHeadPending === prev.prevHeadPending &&
    snap.launchFailure === prev.prevLaunchFailure &&
    snap.launchStarting === prev.prevLaunchStarting &&
    launchFailureSeq === prev.launchFailureSeq &&
    compositeToken === prev.lastToken &&
    announcementId === prev.announcementId &&
    hasActiveSignInRefusal === prev.hasActiveSignInRefusal
  ) {
    return prev
  }

  return {
    scopeKey: snap.scopeKey,
    watermarks,
    prevHeadPending,
    prevLaunchFailure: snap.launchFailure,
    prevLaunchStarting: snap.launchStarting,
    launchFailureSeq,
    lastToken: compositeToken,
    announcementId,
    hasActiveSignInRefusal
  }
}

/**
 * Derives a monotonic refusal-reset key and announcement sequence from real journal, queue,
 * launch, and availability sources (never using raw `useNativeChatUnresolvedFailureRows`).
 */
export function useNativeChatSignInRefusalState(input: {
  scopeKey: string
  structureRows: readonly AgentJournalRenderItem[]
  submissions: readonly AgentJournalSubmission[]
  provisionalLaunch: ReturnType<typeof useNativeChatProvisionalLaunch>
  submits: ReturnType<typeof useStructuredNativeChatSubmitReveal>
  unavailable: AgentSessionUnavailable | null | undefined
  hasLoginCommand: boolean
}): NativeChatSignInRefusalState {
  const {
    scopeKey,
    structureRows,
    submissions,
    provisionalLaunch,
    submits,
    unavailable,
    hasLoginCommand
  } = input

  const unresolvedRow = useMemo(
    () => resolveLatestUnresolvedSignInFailureRow(structureRows, submissions, hasLoginCommand),
    [structureRows, submissions, hasLoginCommand]
  )

  const headCard = submits.queuedMessages.cards[0]
  const headPending = headCard ? submits.queuedMessages.pending(headCard.messageId) : null
  const snapshot: RefusalSnapshot = {
    scopeKey,
    launchLifecycle: provisionalLaunch.lifecycle,
    launchFailure: provisionalLaunch.failure,
    launchFailureReason: provisionalLaunch.failure?.details?.reason ?? '',
    launchStarting: provisionalLaunch.starting,
    headCardId: headCard?.messageId ?? null,
    headCardReturned: headCard?.state === 'returned',
    headPending,
    submissions,
    rowToken: unresolvedRow ? `row:${unresolvedRow.itemId}:${unresolvedRow.sequence}` : '',
    availToken:
      unavailable?.reason === 'notSignedIn' ? `avail:notSignedIn:${unavailable.account ?? ''}` : ''
  }

  const [tracker, setTracker] = useState<RefusalTracker>(() =>
    advanceRefusalTracker(null, snapshot)
  )
  const nextTracker = advanceRefusalTracker(tracker, snapshot)
  if (nextTracker !== tracker) {
    setTracker(nextTracker)
  }

  const diagnostic =
    provisionalLaunch.failure?.causeText ??
    unresolvedRow?.fact?.detail?.text ??
    (headCard?.state === 'returned' ? (headCard.returnedReason ?? undefined) : undefined)

  return {
    refusalResetKey: nextTracker.lastToken,
    refusalAnnouncementId: nextTracker.announcementId,
    diagnostic,
    hasActiveSignInRefusal: nextTracker.hasActiveSignInRefusal
  }
}
