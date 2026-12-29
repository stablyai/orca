import { useCallback, useEffect, useSyncExternalStore } from 'react'
import * as z from 'zod'
import type { AgentJournalQuestion } from '#shared/agent-session/journal/agent-session-journal-types'
import { canonicalJson } from '#shared/json/canonical-json'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { fingerprintString } from '#shared/text/string-fingerprint'
import { subscribeToNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import {
  approvalWordsDraftScopeKey,
  questionAnswerDraftScopeKey
} from '@/store/native-chat/drafts/native-chat-draft-scope'
import {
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

/** Drops a saved answer or approval's words once the host no longer has that prompt open. */
export function useNativeChatQuestionAnswerDraftCleanup(
  sessionId: string,
  controller: Pick<
    ReturnType<typeof useStructuredAgentSession>,
    'readCurrent' | 'status' | 'awaitingPromptAuthority'
  > & { prompts: readonly { itemId: string; revision: number }[] }
): void {
  const isHostAnswer =
    controller.readCurrent && controller.status === 'ready' && !controller.awaitingPromptAuthority
  const openKeys = JSON.stringify(
    controller.prompts.map(({ itemId, revision }) => `${itemId}:${revision}`)
  )
  useEffect(() => {
    if (!isHostAnswer) {
      return
    }
    for (const scopeKey of [
      questionAnswerDraftScopeKey(sessionId),
      approvalWordsDraftScopeKey(sessionId)
    ]) {
      const stored = readStoredAnswer(scopeKey)
      if (stored && !openKeys.includes(JSON.stringify(stored.promptKey))) {
        writeNativeChatDraftCache(scopeKey, '')
      }
    }
  }, [sessionId, isHostAnswer, openKeys])
}
