import { useEffect } from 'react'
import * as z from 'zod'
import { nativeChatAskDismissKey } from '#shared/native-chat/input/questions/native-chat-ask-dismiss-key'
import type { AskPrompt } from '#shared/native-chat/input/questions/native-chat-ask-types'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { questionAnswerDraftScopeKey } from '@/store/native-chat/drafts/native-chat-draft-scope'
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

function readStoredAnswer(sessionId: string) {
  const stored = readNativeChatDraftCache(questionAnswerDraftScopeKey(sessionId))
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
  sessionId: string,
  promptKey: string,
  prompt: AskPrompt
): NativeChatQuestionForm | undefined {
  const stored = readStoredAnswer(sessionId)
  return stored?.promptKey === promptKey && stored.asked === nativeChatAskDismissKey(prompt)
    ? { index: stored.index, selections: stored.selections, otherText: stored.otherText }
    : undefined
}

/** Null drops this prompt's saved answer and leaves another prompt's alone. */
export function writeNativeChatQuestionAnswerDraft(
  sessionId: string,
  promptKey: string,
  prompt: AskPrompt,
  form: NativeChatQuestionForm | null
): void {
  if (form) {
    writeNativeChatDraftCache(
      questionAnswerDraftScopeKey(sessionId),
      JSON.stringify({ v: 1, promptKey, asked: nativeChatAskDismissKey(prompt), ...form })
    )
  } else if (readStoredAnswer(sessionId)?.promptKey === promptKey) {
    writeNativeChatDraftCache(questionAnswerDraftScopeKey(sessionId), '')
  }
}

/** Drops the saved answer once the host no longer has its question open, wherever it was settled. */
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
    const stored = isHostAnswer ? readStoredAnswer(sessionId) : undefined
    if (stored && !openKeys.includes(JSON.stringify(stored.promptKey))) {
      writeNativeChatDraftCache(questionAnswerDraftScopeKey(sessionId), '')
    }
  }, [sessionId, isHostAnswer, openKeys])
}
