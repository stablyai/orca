// The question a chat's composer answers: set by a Needs you card's Reply, cleared by × or a send that
// lands. It is bound to the composer's draft scope (one chat's session), the item's bot on its host, the
// item and the ask it answers, and is never worked out again from what the transcript shows: a send
// with it posts to that ask or, refused, keeps the words and the target for the owner to decide.
import { createContext, useCallback, useContext, useSyncExternalStore } from 'react'
import type { BotRef } from '@/lib/bot-hosts'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { openNativeChatEditDraft } from '../drafts/native-chat-composer-draft-store'
import { closeNativeChatEditDraft } from '../drafts/native-chat-composer-draft-memory'

export type NativeChatItemAnswerTarget = Readonly<{
  bot: BotRef
  uid: string
  itemNumber: number
  /** The ask's event id, as the item read names it. */
  questionEventId: string
  answerLine: number
  /** The asking bot's name, and the question's first line, for the chip. */
  sender: string
  excerpt: string
  /** The transcript row that draws the card, which the chip scrolls to. */
  rowId: string
  draftScopeKey?: string
}>

const targets = new Map<string, NativeChatItemAnswerTarget>()
/** Per scope, the card the chip last asked to ring, and when. */
const rings = new Map<string, { rowId: string; at: number }>()
const listeners = new Set<() => void>()

function emit(): void {
  listeners.forEach((listener) => listener())
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function readNativeChatItemAnswerTarget(scope: string): NativeChatItemAnswerTarget | null {
  return targets.get(scope) ?? null
}

export function setNativeChatItemAnswerTarget(
  scope: string,
  target: NativeChatItemAnswerTarget | null
): void {
  if (target) {
    targets.set(scope, target)
  } else {
    const draftScopeKey = targets.get(scope)?.draftScopeKey
    const hadTarget = targets.delete(scope)
    const hadRing = rings.delete(scope)
    if (!hadTarget && !hadRing) {
      return
    }
    if (draftScopeKey) {
      closeNativeChatEditDraft(draftScopeKey)
    }
  }
  emit()
}

/** Each selection gets its own lease, so late attachment or editor writes cannot reach a later reply. */
export function bindNativeChatItemAnswer(scope: string, target: NativeChatItemAnswerTarget): void {
  if (!targets.has(scope)) {
    const draftScopeKey = `agent-item-answer:${createNonSecureContextUuid()}`
    openNativeChatEditDraft(draftScopeKey, { text: '', images: [] })
    setNativeChatItemAnswerTarget(scope, { ...target, draftScopeKey })
  }
}

/** Clears the target only if it is still `target`: a newer Reply made meanwhile stays. */
export function clearNativeChatItemAnswerTargetIf(
  scope: string,
  target: NativeChatItemAnswerTarget
): void {
  const current = targets.get(scope)
  if (current === target) {
    setNativeChatItemAnswerTarget(scope, null)
  }
}

export function ringNativeChatItemAnswerCard(scope: string, rowId: string): void {
  rings.set(scope, { rowId, at: Date.now() })
  emit()
}

export function useNativeChatItemAnswerTarget(
  scope: string | null
): NativeChatItemAnswerTarget | null {
  return useSyncExternalStore(
    subscribe,
    useCallback(() => (scope === null ? null : (targets.get(scope) ?? null)), [scope])
  )
}

/** When the chip last asked this card to ring, or null. */
export function useNativeChatItemAnswerRing(scope: string | null, rowId: string): number | null {
  return useSyncExternalStore(
    subscribe,
    useCallback(() => {
      const ring = scope === null ? undefined : rings.get(scope)
      return ring?.rowId === rowId ? ring.at : null
    }, [scope, rowId])
  )
}

/** The chat a transcript's Needs you cards answer in: its composer's draft scope and its session. */
export type NativeChatItemAnswerScope = {
  draftScopeKey: string
  sessionId: string | null
  focusComposer: () => void
}

export const NativeChatItemAnswerScopeContext = createContext<NativeChatItemAnswerScope | null>(
  null
)

export function useNativeChatItemAnswerScope(): NativeChatItemAnswerScope | null {
  return useContext(NativeChatItemAnswerScopeContext)
}
