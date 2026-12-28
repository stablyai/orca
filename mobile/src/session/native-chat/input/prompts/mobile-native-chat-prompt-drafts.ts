import { useEffect, useState } from 'react'
import { awaitingCurrentRequestsAuthority } from '../../../../../../src/shared/agent-session/requests/agent-session-current-requests'
import type { StructuredAgentSessionState } from '../../../../../../src/shared/agent-session/view/live-read/structured-agent-session-reducer'
import { setBoundedScopeCacheEntry } from '../../../../../../src/shared/native-chat/input/composer/native-chat-scope-cache'
import { actionableStructuredPrompts } from './mobile-structured-actionable-prompt'
import type { MobileNativeChatAskDrafts } from './use-mobile-native-chat-ask-answers'

type PromptDraft = Pick<MobileNativeChatAskDrafts, 'saved' | 'step'> & {
  /** The note typed to go with a decline. */
  words?: string
  /** When the wait it answers began; the same question can be asked again. */
  startedAt?: number | null
}

// In memory for this app session, as an item's answer card is kept.
const drafts = new Map<string, PromptDraft>()

/** `chat` names the chat on its host, `occurrence` one asking of the prompt. */
export function mobileNativeChatPromptDraftKey(
  chat: string,
  ...occurrence: readonly (string | number | null)[]
): string {
  return `${chat}\0${JSON.stringify(occurrence)}`
}

/** The draft under `key`, unless it answers an earlier wait. Null: the wait's start is unknown. */
function held(key: string, startedAt: number | null): PromptDraft | undefined {
  const draft = drafts.get(key)
  const asked = draft?.startedAt ?? null
  return startedAt === null || asked === null || asked === startedAt ? draft : undefined
}

function save(key: string, change: PromptDraft, startedAt: number | null = null): void {
  const draft = held(key, startedAt)
  setBoundedScopeCacheEntry(drafts, key, {
    ...draft,
    ...change,
    // An answer edited while the start is unknown belongs to the wait on screen, not the earlier one.
    startedAt: startedAt ?? ('saved' in change ? null : draft?.startedAt)
  })
}

export function readMobileNativeChatDeclineWords(key: string | undefined): string {
  return (key !== undefined && drafts.get(key)?.words) || ''
}

export function saveMobileNativeChatDeclineWords(key: string | undefined, words: string): void {
  if (key !== undefined) {
    save(key, { words })
  }
}

/** An ask card's picks, typed words and step under `key`, read when the card mounts. */
export function mobileNativeChatAskDrafts(
  key: string | undefined,
  startedAt: number | null = null
): MobileNativeChatAskDrafts | undefined {
  return key === undefined
    ? undefined
    : {
        get saved() {
          return held(key, startedAt)?.saved
        },
        get step() {
          return held(key, startedAt)?.step
        },
        onChange: (saved) => save(key, { saved }, startedAt),
        onStep: (step) => save(key, { step }, startedAt)
      }
}

/** Part of an ask card's key: steps when the wait's start arrives and the draft shown was an earlier
 *  wait's, unless its answers were edited while the start was unknown. */
export function useMobileNativeChatAskCardOccurrence(
  key: string | undefined,
  startedAt: number | null
): number {
  const saved = key === undefined ? undefined : drafts.get(key)?.saved
  const [card, setCard] = useState({ key, startedAt, saved, occurrence: 0 })
  if (card.key === key && card.startedAt === startedAt) {
    return card.occurrence
  }
  const showsEarlierWait =
    key !== undefined &&
    card.key === key &&
    card.startedAt === null &&
    card.saved === saved &&
    drafts.has(key) &&
    held(key, startedAt) === undefined
  const occurrence = card.occurrence + (showsEarlierWait ? 1 : 0)
  setCard({ key, startedAt, saved, occurrence })
  return occurrence
}

/** The host took the answer. */
export function dropMobileNativeChatPromptDraft(key: string | undefined): void {
  if (key !== undefined) {
    drafts.delete(key)
  }
}

/** Drops the chat's drafts for prompts answered elsewhere or asked again. */
export function retireMobileNativeChatPromptDrafts(
  chat: string,
  openKeys: () => readonly string[]
): void {
  const held = [...drafts.keys()].filter((key) => key.startsWith(`${chat}\0`))
  if (held.length > 0) {
    const open = new Set(openKeys())
    held.filter((key) => !open.has(key)).forEach((key) => drafts.delete(key))
  }
}

/** A draft edited while the start was unknown belongs to the wait on screen once its start arrives. */
export function claimMobileNativeChatPromptDraft(key: string, startedAt: number): void {
  const draft = drafts.get(key)
  if (draft && (draft.startedAt ?? null) === null) {
    save(key, {}, startedAt)
  }
}

/** Only a live read proves a prompt over; a saved copy or a read still under way doesn't. */
export function useRetireStructuredPromptDrafts(
  sessionKey: string,
  state: StructuredAgentSessionState,
  savedAt: number | null
): void {
  useEffect(() => {
    if (state.status === 'ready' && savedAt === null && !awaitingCurrentRequestsAuthority(state)) {
      retireMobileNativeChatPromptDrafts(sessionKey, () =>
        actionableStructuredPrompts(state).map((prompt) =>
          mobileNativeChatPromptDraftKey(sessionKey, prompt.itemId, prompt.revision)
        )
      )
    }
  }, [sessionKey, state, savedAt])
}
