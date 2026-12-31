import { useCallback, useEffect, useEffectEvent, useSyncExternalStore } from 'react'
import * as z from 'zod'
import { readStructuredAgentSessionItem } from '@/runtime/native-chat/journal/structured-agent-session-journal-reads'
import { supportsStructuredAgentSessionItemDetail } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-support'
import type {
  AgentJournalItemBody,
  AgentJournalQuestion
} from '#shared/agent-session/journal/agent-session-journal-types'
import { agentSessionPromptQuestions } from '#shared/agent-session/requests/prompts/agent-session-question-answer'
import { formatAskAnswer } from '#shared/native-chat/input/questions/native-chat-ask-answer'
import { structuredQuestionCard } from '#shared/native-chat/input/questions/structured-agent-question-card'
import { ORCHESTRATION_COORDINATOR_APPROVAL_CALLER_PREFIX } from '#shared/orchestration/approvals/worker-approval-payload'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { canonicalJson } from '#shared/json/canonical-json'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { fingerprintString } from '#shared/text/string-fingerprint'
import { nativeChatComposerDraftWriteSettled } from '@/store/native-chat/drafts/native-chat-composer-draft-persistence'
import { subscribeToNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import {
  approvalWordsDraftScopeKey,
  questionAnswerDraftScopeKey,
  structuredAgentSessionDraftScopeKey
} from '@/store/native-chat/drafts/native-chat-draft-scope'
import {
  appendNativeChatDraftCache,
  readNativeChatDraftCache,
  writeNativeChatDraftCache
} from '@/store/native-chat/drafts/native-chat-draft-views'
import type { useStructuredAgentSession } from '../session/structured/use-structured-agent-session'

export type NativeChatQuestionForm = {
  index: number
  selections: number[][]
  otherText: string[]
}

export type NativeChatQuestionAnswerDraftKey = {
  sessionId: string
  promptKey: string
  /** Fingerprint of the whole request, `nativeChatQuestionsAskedKey` for a question. */
  asked: string
}

/** Covers the whole definition: saved picks are indices, so other option ids or inputs are another question. */
export function nativeChatQuestionsAskedKey(questions: readonly AgentJournalQuestion[]): string {
  return fingerprintString(canonicalJson(questions))
}

// One answer per chat; `asked` guards against a provider that reuses an item id for another question.
const StoredAnswer = lazyZodSchema(() =>
  z.object({
    v: z.literal(1),
    promptKey: z.string(),
    asked: z.string(),
    index: z.number(),
    selections: z.array(z.array(z.number())),
    otherText: z.array(z.string())
  })
)

function readStoredAnswer(scopeKey: string) {
  const stored = readNativeChatDraftCache(scopeKey)
  if (!stored) {
    return undefined
  }
  try {
    return StoredAnswer.safeParse(JSON.parse(stored)).data
  } catch {
    return undefined
  }
}

export function readNativeChatQuestionAnswerDraft(
  { sessionId, promptKey, asked }: NativeChatQuestionAnswerDraftKey,
  scopeKey = questionAnswerDraftScopeKey(sessionId)
): NativeChatQuestionForm | undefined {
  const stored = readStoredAnswer(scopeKey)
  return stored?.promptKey === promptKey && stored.asked === asked
    ? { index: stored.index, selections: stored.selections, otherText: stored.otherText }
    : undefined
}

/** Null drops this prompt's saved answer and leaves another prompt's alone. */
export function writeNativeChatQuestionAnswerDraft(
  { sessionId, promptKey, asked }: NativeChatQuestionAnswerDraftKey,
  form: NativeChatQuestionForm | null,
  scopeKey = questionAnswerDraftScopeKey(sessionId)
): void {
  if (form) {
    writeNativeChatDraftCache(scopeKey, JSON.stringify({ v: 1, promptKey, asked, ...form }))
  } else if (readStoredAnswer(scopeKey)?.promptKey === promptKey) {
    writeNativeChatDraftCache(scopeKey, '')
  }
}

/** The words typed on a chat's open approval, saved apart from the answer to its question. */
export function useNativeChatApprovalWords(key: NativeChatQuestionAnswerDraftKey | null) {
  const scopeKey = key ? approvalWordsDraftScopeKey(key.sessionId) : undefined
  const subscribe = useCallback(
    (listener: () => void) =>
      scopeKey === undefined ? () => {} : subscribeToNativeChatComposerDraft(scopeKey, listener),
    [scopeKey]
  )
  const words = useSyncExternalStore(subscribe, () =>
    key ? (readNativeChatQuestionAnswerDraft(key, scopeKey)?.otherText[0] ?? '') : ''
  )
  const setWords = (text: string): void => {
    if (key) {
      const form = text ? { index: 0, selections: [], otherText: [text] } : null
      writeNativeChatQuestionAnswerDraft(key, form, scopeKey)
    }
  }
  /** Puts refused words back, unless something was typed since. */
  const returnWords = (text: string): void => {
    if (scopeKey && !readStoredAnswer(scopeKey)) {
      setWords(text)
    }
  }
  return { words, setWords, returnWords }
}

/** Removes a prompt's saved words while the person's Cancel is on its way: the host can first record
 *  the turn's end, which would hand them back. `cancel` resolves false when the prompt was not cancelled. */
export async function dropNativeChatPromptWordsOnCancel(
  sessionId: string,
  promptKey: string,
  cancel: () => Promise<boolean>
): Promise<void> {
  const dropped = [questionAnswerDraftScopeKey(sessionId), approvalWordsDraftScopeKey(sessionId)]
    .filter((scopeKey) => readStoredAnswer(scopeKey)?.promptKey === promptKey)
    .map((scopeKey) => ({ scopeKey, stored: readNativeChatDraftCache(scopeKey) }))
  for (const { scopeKey } of dropped) {
    writeNativeChatDraftCache(scopeKey, '')
  }
  if (await cancel().catch(() => false)) {
    return
  }
  for (const { scopeKey, stored } of dropped) {
    if (!readStoredAnswer(scopeKey)) {
      writeNativeChatDraftCache(scopeKey, stored)
    }
  }
}

/** Typed text only. A form of several questions quotes each one, as an answer sent as a message does. */
function unsentWords(body: AgentJournalItemBody | undefined, otherText: readonly string[]): string {
  const questions = body?.kind === 'question' ? agentSessionPromptQuestions(body) : []
  const typed = otherText.map((text, index) =>
    text.trim() === '' || text === questions[index]?.freeTextInput?.initialValue ? '' : text
  )
  return questions.length > 1
    ? formatAskAnswer(
        { ...structuredQuestionCard(questions).prompt, replyAsMessage: true },
        typed.map((other) => ({ indices: [], other }))
      )
    : typed.filter(Boolean).join('\n\n')
}

/** Ends a closed prompt's saved words: cleared once a person answered or dismissed it, otherwise
 *  moved to the chat's message box. An unknown reason keeps them. */
function settleClosedPromptWords(
  sessionId: string,
  scopeKey: string,
  promptKey: string,
  body: AgentJournalItemBody | undefined
): void {
  const stored = readStoredAnswer(scopeKey)
  if (stored?.promptKey !== promptKey) {
    return
  }
  const clear = (): void => {
    if (readStoredAnswer(scopeKey)?.promptKey === promptKey) {
      writeNativeChatDraftCache(scopeKey, '')
    }
  }
  const resolution =
    body?.kind === 'question' || body?.kind === 'approval' ? body.resolution : undefined
  // Hosts that predate `cancelCause` still name who dismissed the prompt.
  const byPerson =
    !resolution?.resolvedBy?.startsWith(ORCHESTRATION_COORDINATOR_APPROVAL_CALLER_PREFIX) &&
    (resolution?.state === 'resolved' ||
      resolution?.cancelCause === 'dismissed' ||
      typeof resolution?.resolvedBy === 'string')
  const words = byPerson ? '' : unsentWords(body, stored.otherText)
  const composerScopeKey = structuredAgentSessionDraftScopeKey(sessionId)
  // Added before cleared: a crash in between adds them again, which the message box ignores.
  if (appendNativeChatDraftCache(composerScopeKey, words)) {
    clear()
  } else {
    void nativeChatComposerDraftWriteSettled(composerScopeKey).then((saved) => saved && clear())
  }
}

type PromptSource = Pick<
  ReturnType<typeof useStructuredAgentSession>,
  'readCurrent' | 'status' | 'awaitingPromptAuthority' | 'liveJournalItems'
> & { prompts: readonly { itemId: string; revision: number }[] }

function useClosedPromptWords(
  sessionId: string,
  scopeKey: string,
  target: RuntimeClientTarget,
  { prompts, liveJournalItems, ...host }: PromptSource
): void {
  const subscribe = useCallback(
    (listener: () => void) => subscribeToNativeChatComposerDraft(scopeKey, listener),
    [scopeKey]
  )
  const promptKey = useSyncExternalStore(subscribe, () => readStoredAnswer(scopeKey)?.promptKey)
  const isClosed =
    promptKey !== undefined &&
    host.readCurrent &&
    host.status === 'ready' &&
    !host.awaitingPromptAuthority &&
    !prompts.some(({ itemId, revision }) => `${itemId}:${revision}` === promptKey)
  const closedKey = isClosed ? promptKey : undefined
  const itemId = closedKey?.slice(0, closedKey.lastIndexOf(':'))
  const isAskedAgain = prompts.some((prompt) => prompt.itemId === itemId)
  const loaded = itemId ? liveJournalItems.find((item) => item.itemId === itemId)?.body : undefined
  const settle = useEffectEvent((key: string, body: AgentJournalItemBody | undefined) => {
    const isPending =
      (body?.kind === 'question' || body?.kind === 'approval') &&
      body.resolution.state === 'pending'
    // The host closed it but its outcome has not arrived, unless it now asks something else.
    if (!isPending || isAskedAgain) {
      settleClosedPromptWords(sessionId, scopeKey, key, body)
    }
  })
  const readUnloaded = useEffectEvent(async (id: string) =>
    (await supportsStructuredAgentSessionItemDetail(target))
      ? ((await readStructuredAgentSessionItem(target, sessionId, id))?.body ?? undefined)
      : undefined
  )
  useEffect(() => {
    if (closedKey === undefined || itemId === undefined) {
      return
    }
    if (loaded) {
      settle(closedKey, loaded)
      return
    }
    let isStale = false
    void readUnloaded(itemId)
      .catch(() => undefined)
      .then((body) => isStale || settle(closedKey, body))
    return () => {
      isStale = true
    }
  }, [closedKey, itemId, loaded, isAskedAgain])
}

/** Ends a saved answer or approval's words once the host no longer has that prompt open. */
export function useNativeChatQuestionAnswerDraftCleanup(
  sessionId: string,
  target: RuntimeClientTarget,
  controller: PromptSource
): void {
  useClosedPromptWords(sessionId, questionAnswerDraftScopeKey(sessionId), target, controller)
  useClosedPromptWords(sessionId, approvalWordsDraftScopeKey(sessionId), target, controller)
}
