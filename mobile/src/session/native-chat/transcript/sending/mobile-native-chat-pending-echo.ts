import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import type { MobileNativeChatDraftDestination } from '../../composer/drafts/mobile-native-chat-draft-inputs'
import type { MobileNativeChatOwnInputs } from '../../composer/delivery/mobile-native-chat-send'
import {
  assignNativeChatPendingOccurrence,
  nativeChatPendingContentKey
} from '#shared/native-chat/transcript/pending-sends/native-chat-pending-occurrence'
import {
  NATIVE_CHAT_PENDING_SEND_LIMIT,
  prunePendingSends,
  rejectNativeChatPendingSend,
  matchNativeChatPendingSends,
  type NativeChatPendingSend
} from '#shared/native-chat/transcript/pending-sends/native-chat-pending-sends'

export type MobileNativeChatPendingMessage = NativeChatPendingSend & {
  // Phone-local preview URIs; these echoes retire only once their preview binds to a transcript row.
  images?: string[]
  /** Refused, and kept in the chat with what sending it again needs. */
  resend?: MobileNativeChatOwnInputs
}

export type MobileNativeChatSendOrigin = {
  draftKey: string
  draftDestination: MobileNativeChatDraftDestination
  draftEditGeneration: number
  /** The draft it was typed in, when that answers a question: the chat's own message otherwise. */
  draftQuestion?: string | null
  pendingKey: string | null
  normalizedText: string
  boundary: Pick<
    NativeChatPendingSend,
    'afterMessageId' | 'afterMessageTimestamp' | 'afterEmptyTranscriptSessionId'
  >
  sentAt: number
  queuedDuringWorkingEpoch?: number | null
}

type PendingByKey = Record<string, MobileNativeChatPendingMessage[]>

export function combineMobileNativeChatPending(
  session: MobileNativeChatPendingMessage[],
  waiting: readonly MobileNativeChatPendingMessage[]
): MobileNativeChatPendingMessage[] {
  if (waiting.length === 0) {
    return session
  }
  const sessionIds = new Set(session.map((item) => item.id))
  return [...session, ...waiting.filter((item) => !sessionIds.has(item.id))]
}

export function appendMobileNativeChatPending(
  previous: PendingByKey,
  key: string,
  id: string,
  origin: MobileNativeChatSendOrigin,
  text: string,
  images?: string[]
): PendingByKey {
  // Sent again, a refused message takes its own place back rather than showing twice.
  const current = (previous[key] ?? []).filter((candidate) => candidate.id !== id)
  const claimed = new Set(current.flatMap((candidate) => candidate.claimedGluedRowIds ?? []))
  const entry = assignNativeChatPendingOccurrence<MobileNativeChatPendingMessage>(
    current.filter((candidate) => candidate.delivery !== 'rejected'),
    {
      id,
      text,
      sentAt: origin.sentAt,
      queuedDuringWorkingEpoch: origin.queuedDuringWorkingEpoch,
      ...origin.boundary,
      ...(images?.length ? { images } : {}),
      ...(claimed.size > 0 ? { claimedGluedRowIds: [...claimed] } : {})
    }
  )
  // Numbered here, or a refused copy still listed would make this one wait for a second row.
  const next = [...current, { matchingOccurrence: 1, ...entry }]
  // A refused message is the only copy of its words on screen, so it never counts.
  let excess =
    next.filter((item) => item.delivery !== 'rejected').length - NATIVE_CHAT_PENDING_SEND_LIMIT
  return {
    ...previous,
    [key]: next.filter((item) => item.delivery === 'rejected' || excess-- <= 0)
  }
}

function updatePendingEntry(
  previous: PendingByKey,
  id: string,
  update: (entries: MobileNativeChatPendingMessage[]) => MobileNativeChatPendingMessage[]
): PendingByKey {
  const key = Object.keys(previous).find((each) => previous[each]!.some((item) => item.id === id))
  return key === undefined ? previous : { ...previous, [key]: update(previous[key]!) }
}

/** Keeps a refused send where it is drawn, with what sending it again needs. */
export function refuseMobileNativeChatPending(
  previous: PendingByKey,
  id: string,
  resend: MobileNativeChatOwnInputs
): PendingByKey {
  return updatePendingEntry(previous, id, (entries) =>
    rejectNativeChatPendingSend(entries, id).map((item) => {
      if (item.id !== id) {
        return item
      }
      // Without words, only its paths can tell its row from another photo's.
      const imagePaths = item.text.trim() ? undefined : resend.images.map(({ path }) => path)
      return { ...item, resend, ...(imagePaths ? { imagePaths } : {}) }
    })
  )
}

/** Takes a send out of the chat: its words went back to the box or the queue. */
export function withdrawMobileNativeChatPending(previous: PendingByKey, id: string): PendingByKey {
  return updatePendingEntry(previous, id, (entries) =>
    rejectNativeChatPendingSend(entries, id).filter((item) => item.id !== id)
  )
}

export function mergeWaitingSessionPending(
  previous: PendingByKey,
  sessionKey: string,
  waiting: readonly MobileNativeChatPendingMessage[]
): PendingByKey {
  const current = previous[sessionKey] ?? []
  const currentIds = new Set(current.map((item) => item.id))
  const moved = waiting.filter((item) => !currentIds.has(item.id))
  return moved.length > 0 ? { ...previous, [sessionKey]: [...current, ...moved] } : previous
}

export function removeWaitingSessionPending(
  previous: PendingByKey,
  draftKey: string,
  movedIds: ReadonlySet<string>
): PendingByKey {
  const remaining = (previous[draftKey] ?? []).filter((item) => !movedIds.has(item.id))
  if (remaining.length > 0) {
    return { ...previous, [draftKey]: remaining }
  }
  if (!(draftKey in previous)) {
    return previous
  }
  const next = { ...previous }
  delete next[draftKey]
  return next
}

export function retireLandedMobileNativeChatPending(
  messages: readonly NativeChatMessage[],
  previous: PendingByKey,
  key: string,
  landedImagePendingIds: ReadonlySet<string>
): PendingByKey {
  const current = previous[key] ?? []
  const keptById = new Map(prunePendingSends(current, messages).map((item) => [item.id, item]))
  let changed = false
  const next = current.flatMap((item) => {
    const kept = keptById.get(item.id)
    if (landedImagePendingIds.has(item.id)) {
      changed = true
      // The preview now lives on its row; a caption stays a plain send so it can retire with glued neighbours.
      if (!kept || nativeChatPendingContentKey(kept) === 'empty') {
        return []
      }
      const { images: _bound, ...caption } = kept
      return [caption]
    }
    if (kept) {
      if (kept !== item) {
        changed = true
      }
      return [kept]
    }
    if (item.images?.length) {
      return [item]
    }
    changed = true
    return []
  })
  if (!changed) {
    return previous
  }
  if (next.length) {
    return { ...previous, [key]: next }
  }
  const remaining = { ...previous }
  delete remaining[key]
  return remaining
}

export function matchMobileNativeChatPending(
  messages: readonly NativeChatMessage[],
  current: MobileNativeChatPendingMessage[]
) {
  const matches = current.length ? matchNativeChatPendingSends(current, messages) : []
  let landedEchoes: Map<string, string> | undefined
  const next = current.filter((item, index) => {
    const match = matches[index]
    if (!match?.retired || item.images?.length) {
      return true
    }
    if (match.matchedRowId) {
      landedEchoes ??= new Map()
      landedEchoes.set(item.id, match.matchedRowId)
    }
    return false
  })
  return { visiblePending: next.length === current.length ? current : next, matches, landedEchoes }
}
