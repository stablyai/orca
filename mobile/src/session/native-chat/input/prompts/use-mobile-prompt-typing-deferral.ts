import { useState } from 'react'
import type { AskPrompt } from '../../../../../../src/shared/native-chat/input/questions/native-chat-ask-types'
import type { MobileChatPermission } from './mobile-native-chat-permission'
import { mobileChatQuestionKey, type MobileChatQuestion } from './mobile-native-chat-question'

/** Holds a newly arrived prompt folded while the user is composing, until they expand it or it clears. */
export function useMobilePromptTypingDeferral(
  promptId: string | null,
  composerActive: boolean
): { deferred: boolean; expand: () => void; expandPrompt: (targetId: string) => void } {
  const [seen, setSeen] = useState(() => ({
    id: promptId,
    deferred: promptId !== null && composerActive
  }))
  const deferred = promptId === null ? false : promptId === seen.id ? seen.deferred : composerActive
  if (promptId !== seen.id) {
    setSeen({ id: promptId, deferred })
  }
  return {
    deferred,
    expand: () => {
      if (promptId !== null) {
        setSeen((current) =>
          current.id === promptId ? { id: promptId, deferred: false } : current
        )
      }
    },
    expandPrompt: (targetId: string) => {
      setSeen({ id: targetId, deferred: false })
    }
  }
}

/** Occurrence id and strip title for whichever card MobileNativeChatPromptCard would show. */
export function activeMobileNativeChatPrompt({
  surfaceId = '',
  ask,
  askKey,
  permission,
  promptKey,
  question
}: {
  surfaceId?: string
  ask?: AskPrompt | null
  askKey?: string | null
  permission?: MobileChatPermission | null
  promptKey?: string | null
  question?: MobileChatQuestion | null
}): { id: string; title: string } | null {
  if (ask) {
    const key = askKey ?? JSON.stringify(ask.questions.map((entry) => entry.question))
    return { id: `${surfaceId}\0ask\0${key}`, title: ask.questions[0]?.question ?? '' }
  }
  if (permission) {
    // Durable structured approvals carry an O(1) itemId stable across revision bumps.
    const key =
      permission.prompt?.itemId ??
      promptKey ??
      JSON.stringify({ ...permission, options: undefined })
    return { id: `${surfaceId}\0permission\0${key}`, title: permission.title }
  }
  if (question) {
    const key = question.prompt?.itemId ?? mobileChatQuestionKey(question)
    return {
      id: `${surfaceId}\0question\0${key}`,
      title: question.questions?.[0]?.question ?? question.question
    }
  }
  return null
}
