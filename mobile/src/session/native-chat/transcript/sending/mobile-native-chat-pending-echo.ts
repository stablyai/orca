import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import type { MobileNativeChatDraftDestination } from '../../composer/drafts/mobile-native-chat-draft-inputs'
import {
  assignNativeChatPendingOccurrence,
  nativeChatPendingContentKey
} from '../../../../../../src/shared/native-chat/transcript/pending-sends/native-chat-pending-occurrence'
import {
  NATIVE_CHAT_PENDING_SEND_LIMIT,
  prunePendingSends,
  matchNativeChatPendingSends,
  type NativeChatPendingSend
} from '../../../../../../src/shared/native-chat/transcript/pending-sends/native-chat-pending-sends'

export type MobileNativeChatPendingMessage = NativeChatPendingSend & {
  // Phone-local preview URIs; these echoes retire only once their preview binds to a transcript row.
  images?: string[]
}

export type MobileNativeChatSendOrigin = {
  draftKey: string
  draftDestination: MobileNativeChatDraftDestination
  draftEditGeneration: number
  /** The draft it was typed in, when that answers a question: the chat's own message otherwise. */
  draftQuestion?: string | null
  pendingKey: string | null
  earlierPendingIds?: readonly string[]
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
  images?: string[],
  settled?: ReadonlyMap<string, string>
): PendingByKey {
  const current = previous[key] ?? []
  const claimed = new Set(current.flatMap((candidate) => candidate.claimedGluedRowIds ?? []))
  for (const earlier of origin.earlierPendingIds ?? []) {
    const row = settled?.get(earlier)
    if (row && !current.some((candidate) => candidate.id === earlier)) {
      claimed.add(row)
    }
  }
  const entry = assignNativeChatPendingOccurrence<MobileNativeChatPendingMessage>(current, {
    id,
    text,
    sentAt: origin.sentAt,
    queuedDuringWorkingEpoch: origin.queuedDuringWorkingEpoch,
    ...origin.boundary,
    ...(images?.length ? { images } : {}),
    ...(claimed.size > 0 ? { claimedGluedRowIds: [...claimed] } : {})
  })
  return { ...previous, [key]: [...current, entry].slice(-NATIVE_CHAT_PENDING_SEND_LIMIT) }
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

// A second send can start before an invocation arrives but be acknowledged after its owner retires.
export function rememberMobileSkillEchoes(
  settled: Map<string, string>,
  current: MobileNativeChatPendingMessage[],
  matches: ReturnType<typeof matchNativeChatPendingSends>
): void {
  for (const { index, foldedMatchId } of matches) {
    if (foldedMatchId) {
      settled.set(current[index]!.id, foldedMatchId)
      if (settled.size > NATIVE_CHAT_PENDING_SEND_LIMIT) {
        settled.delete(settled.keys().next().value!)
      }
    }
  }
}
