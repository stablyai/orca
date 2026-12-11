import { useEffect, useMemo, useRef, useState } from 'react'
import * as z from 'zod'
import type { AgentJournalQuestion } from '#shared/agent-session/journal/agent-session-journal-types'
import { awaitingCurrentRequestsAuthority } from '#shared/agent-session/requests/agent-session-current-requests'
import type { StructuredAgentSessionState } from '#shared/agent-session/view/live-read/structured-agent-session-reducer'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import { parseAskFromStatus } from '#shared/native-chat/input/native-chat-ask'
import { nativeChatAskDismissKey } from '#shared/native-chat/input/questions/native-chat-ask-dismiss-key'
import { canonicalJson } from '#shared/json/canonical-json'
import { parseJsonOrNull } from '#shared/json/parse-json-or-null'
import { fingerprintString } from '#shared/text/string-fingerprint'
import { setBoundedScopeCacheEntry } from '#shared/native-chat/input/composer/native-chat-scope-cache'
import {
  isDurableDraftLoaded,
  loadDurableDraftFields,
  readDurableDraftFields,
  updateDurableDraftField,
  useDurableDraftField
} from '../../../../drafts/durable-draft-fields'
import { durableDraftRowKey } from '../../../../drafts/durable-draft-rows'
import { chatIdentityHostId } from '../../transcript/persistence/mobile-native-chat-transcript-store'
import { actionableStructuredPrompts } from './mobile-structured-actionable-prompt'
import type { MobileNativeChatAskDrafts } from './use-mobile-native-chat-ask-answers'

// Held outside the cards so a card that remounts (chat to drawer and back) keeps a half-typed answer.
const MAX_KEPT = 20
const askAnswers = new Map<string, Record<string, MobileNativeChatAskDraft>>()
const declineWords = new Map<string, string>()
const askSteps = new Map<string, number>()

function keep<T>(store: Map<string, T>, key: string, value: T): void {
  store.delete(key)
  store.set(key, value)
  if (store.size > MAX_KEPT) {
    store.delete(store.keys().next().value!)
  }
}

export function promptAskDrafts(key: string): MobileNativeChatAskDrafts {
  return { saved: askAnswers.get(key), onChange: (answers) => keep(askAnswers, key, answers) }
}

// A chat's one saved note and one saved answer, each behind the key of the request it is for.
const promptRow = (chat: string): string =>
  durableDraftRowKey(chatIdentityHostId(chat), 'approvalWords', '', chat)
const promptRowOf = (key: string): string => promptRow(key.slice(0, key.lastIndexOf('\0')))

export function useMobileNativeChatDeclineWords(key: string | undefined) {
  const row = key === undefined ? null : promptRowOf(key)
  const [saved, setSaved] = useDurableDraftField(row, 'words')
  const [kept, setKept] = useState(() => (key && drafts.get(key)?.words) || '')
  const prefix = `${key}\0`
  const restored = saved.startsWith(prefix) ? saved.slice(prefix.length) : null
  // The chat has one saved note, which typing on another request replaces.
  useEffect(() => {
    if (key !== undefined && restored !== null) {
      setKept(restored)
      save(key, { words: restored })
    }
  }, [key, restored])
  const words = restored ?? kept
  const change = (text: string): void => {
    setKept(text)
    if (key !== undefined) {
      save(key, { words: text })
    }
    setSaved((current) => (text ? prefix + text : current.startsWith(prefix) ? '' : current))
  }
  return [words, change] as const
}

/** An ask card's picks, typed words and step under `key`, read when the card mounts. */
export function mobileNativeChatAskDrafts(
  key: string | undefined,
  wait: TerminalAskWait | null = null,
  onSaved?: (key: string) => void
): MobileNativeChatAskDrafts | undefined {
  return key === undefined
    ? undefined
    : {
        get saved() {
          return held(key, wait)?.saved
        },
        get step() {
          return held(key, wait)?.step
        },
        onChange: (saved, editedKey) => {
          save(key, { saved }, wait, editedKey)
          onSaved?.(key)
        },
        onStep: (step) => {
          save(key, { step }, wait)
          onSaved?.(key)
        }
      }
}

const savedAnswersSchema = z.object({
  saved: z.record(z.string(), z.object({ picks: z.array(z.number()), other: z.string() })),
  step: z.number().optional()
})

// A saved answer whose read never lands must not keep its question off the screen.
const SAVED_ANSWER_WAIT_MS = 2_000

function savedAnswer(key: string, prefix: string): PromptDraft | undefined {
  const { answers } = readDurableDraftFields(promptRowOf(key))
  if (drafts.has(key) || !answers?.startsWith(prefix)) {
    return undefined
  }
  return savedAnswersSchema.safeParse(parseJsonOrNull(answers.slice(prefix.length))).data
}

/** A structured question's drafts, which also outlive the page. The card waits for `ready`: a pick or a
 *  cancel made before the device has answered would be up against the saved answer. */
export function useMobileStructuredAskDrafts(
  key: string | undefined,
  questions: readonly AgentJournalQuestion[]
): { drafts: MobileNativeChatAskDrafts | undefined; ready: boolean } {
  const [settledKey, setSettledKey] = useState<string>()
  // Picks are positions, so they come back only to the very same questions.
  const prefix = `${key}\0${fingerprintString(canonicalJson(questions))}\0`
  const settled = key === undefined || settledKey === key
  // Not joining the row's queue: a write whose reply was lost would hide the chat's every question.
  const loaded = !settled && isDurableDraftLoaded(promptRowOf(key))
  const restored = loaded ? savedAnswer(key, prefix) : undefined
  useEffect(() => {
    if (key === undefined) {
      return
    }
    const restore = (): void => {
      const saved = savedAnswer(key, prefix)
      if (saved) {
        save(key, saved)
      }
    }
    if (loaded || drafts.has(key)) {
      restore()
      return
    }
    let current = true
    const settle = (): void => {
      if (current) {
        // Only once: a later read must not change the answer under an open card.
        current = false
        clearTimeout(timer)
        restore()
        setSettledKey(key)
      }
    }
    const timer = setTimeout(settle, SAVED_ANSWER_WAIT_MS)
    void loadDurableDraftFields(promptRowOf(key)).then(settle)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [key, prefix, loaded])
  const keep = (draftKey: string): void => {
    const { saved = {}, step } = drafts.get(draftKey) ?? {}
    const begun =
      step ||
      Object.entries(saved).some(
        ([question, { picks, other }]) =>
          picks.length > 0 ||
          other !== (questions[Number(question)]?.freeTextInput?.initialValue ?? '')
      )
    updateDurableDraftField(promptRowOf(draftKey), 'answers', (kept) =>
      begun ? prefix + JSON.stringify({ saved, step }) : kept.startsWith(prefix) ? '' : kept
    )
  }
  const kept = mobileNativeChatAskDrafts(key, null, keep)
  return {
    drafts: kept && restored ? { ...kept, ...restored } : kept,
    ready: settled || loaded || drafts.has(key)
  }
}

/** Clears the chat's saved note and answer whose request `isOver`. */
function retireSavedPromptFields(row: string, isOver: (saved: string) => boolean): void {
  for (const [field, saved] of Object.entries(readDurableDraftFields(row))) {
    if (isOver(saved)) {
      updateDurableDraftField(row, field, '')
    }
  }
}

/** Remount a repeated question only when the card would keep answers from the previous wait. */
export function useMobileNativeChatAskCardOccurrence(
  key: string | undefined,
  wait: TerminalAskWait | null
): number {
  const draft = key === undefined ? undefined : drafts.get(key)
  const claimed = draft ? occurrenceOf(draft, wait) : 0
  const discards = draft?.discards ?? 0
  const [card, setCard] = useState({ key, wait, claimed, discards, occurrence: 0 })
  if (
    card.key === key &&
    card.wait === wait &&
    card.claimed === claimed &&
    card.discards === discards
  ) {
    return card.occurrence
  }
  // An unstamped update can drop cached answers during a gap while the card stays frozen.
  const reset =
    card.key === key &&
    draft &&
    (card.claimed !== claimed ||
      (card.wait === null && (card.discards !== discards || hasEarlierAnswers(draft, wait))))
  const occurrence = card.occurrence + (reset ? 1 : 0)
  setCard({ key, wait, claimed, discards, occurrence })
  return occurrence
}

/** The host took the answer. */
export function dropMobileNativeChatPromptDraft(key: string | undefined): void {
  if (key !== undefined) {
    drafts.delete(key)
    retireSavedPromptFields(promptRowOf(key), (saved) => saved.startsWith(`${key}\0`))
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

/** Bind unresolved edits to the confirmed wait and discard answers from a previous one. */
export function claimMobileNativeChatPromptDraft(
  key: string,
  wait: TerminalAskWait,
  terminal?: TerminalContinuity
): void {
  const draft = held(key, wait, terminal)
  if (draft && (draft.wait !== wait || draft.pending)) {
    setBoundedScopeCacheEntry(drafts, key, { ...draft, wait, pending: undefined })
  }
}

// Relays re-date rows on replay. A Claude lead's own wait time survives a fresh receiver.
export function useTerminalAskWait(
  status: AgentStatusEntry | null | undefined
): TerminalAskWait | null {
  const live =
    (status?.state === 'waiting' || status?.state === 'blocked') && !status.restoredUnconfirmed
      ? status
      : null
  const lead =
    live?.agentType === 'claude' && live.mainAgent?.state === live.state ? live.mainAgent : null
  const startedAt = lead?.stateStartedAt ?? live?.stateStartedAt
  const observation = live?.interactivePromptObservation ?? live?.observation
  const authorityId = observation?.authorityId
  const snapshot = observation?.origin === 'hook' && observation.kind === 'snapshot'
  // Without a receiver stamp, a cold replay can have the same times as a live entry.
  const update = authorityId === undefined || (live && live.updatedAt > live.stateStartedAt)
  const source = lead ? 'lead' : snapshot ? 'snapshot' : update ? 'update' : 'entry'
  const legacyRowStart =
    lead || (live?.agentType === 'claude' && !live.mainAgent && !authorityId)
      ? live?.stateStartedAt
      : undefined
  return useMemo<TerminalAskWait | null>(
    () => (startedAt == null ? null : { startedAt, source, authorityId, legacyRowStart }),
    [startedAt, source, authorityId, legacyRowStart]
  )
}

/** In Terminal view the chat observer is off, but a live ask can still confirm the wait. */
export function useClaimTerminalAskDraft(
  chat: string | null,
  status: AgentStatusEntry | null | undefined
): void {
  const sessionId = status?.providerSession?.id
  const prompt = status?.interactivePrompt
  const wait = useTerminalAskWait(status)
  const tool = status?.toolName
  const ended =
    !status?.restoredUnconfirmed && (status?.state === 'working' || status?.state === 'done')
  const last = useRef<{ chat: string; key?: string } | null>(null)
  useEffect(() => {
    if (!chat || drafts.size === 0) {
      last.current = null
      return
    }
    if (!wait || !sessionId || !prompt) {
      if (ended) {
        last.current = { chat }
      }
      return
    }
    const ask = parseAskFromStatus(prompt, tool)
    if (!ask || ask.replyAsMessage) {
      return
    }
    const key = mobileNativeChatPromptDraftKey(chat, sessionId, nativeChatAskDismissKey(ask))
    const previous = last.current
    claimMobileNativeChatPromptDraft(
      key,
      wait,
      previous?.chat !== chat ? undefined : previous.key === key ? 'continuous' : 'gap'
    )
    last.current = { chat, key }
  }, [chat, ended, sessionId, prompt, wait, tool])
}

/** Only a live read proves a prompt over; a saved copy or a read still under way doesn't. */
export function useRetireStructuredPromptDrafts(
  sessionKey: string,
  state: StructuredAgentSessionState,
  savedAt: number | null
): void {
  const settled =
    state.status === 'ready' && savedAt === null && !awaitingCurrentRequestsAuthority(state)
  useEffect(() => {
    if (!settled) {
      return
    }
    let open: string[] | undefined
    const openKeys = () =>
      (open ??= actionableStructuredPrompts(state).map((prompt) =>
        mobileNativeChatPromptDraftKey(sessionKey, prompt.itemId, prompt.revision)
      ))
    retireMobileNativeChatPromptDrafts(sessionKey, openKeys)
    // Not subscribed: this hook runs in the session screen, which must not render on every key press.
    const row = promptRow(sessionKey)
    let current = true
    void loadDurableDraftFields(row).then(() => {
      if (current) {
        retireSavedPromptFields(
          row,
          (saved) => !openKeys().some((key) => saved.startsWith(`${key}\0`))
        )
      }
    })
    return () => {
      current = false
    }
  }, [sessionKey, state, settled])
}
