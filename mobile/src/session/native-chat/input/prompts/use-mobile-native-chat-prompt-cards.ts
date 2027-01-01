import { useEffect, useMemo, useState } from 'react'
import { retireMobileNativeChatAskFiles } from './use-mobile-native-chat-ask-attachments'
import type { MobileNativeChatController } from '../../mobile-native-chat-controller-contract'
import { dropMobileNativeChatPromptDraft } from './mobile-native-chat-prompt-drafts'
import { mobileChatQuestionKey } from './mobile-native-chat-question'
import type { MobileNativeChatCollapsedPrompt } from './MobileNativeChatPromptStrip'
import { approvalHoldsComposer } from '#shared/native-chat/input/native-chat-interactive-prompt'
import type { useMobileStructuredAgentSession } from '../../agent-session/use-mobile-structured-agent-session'
import { useNativeChatAcceptedAction } from './use-native-chat-action-outcomes'
import { useMobileNativeChatPromptPresentation } from './use-mobile-native-chat-prompt-presentation'
import { useOptionalRouteCapability } from '../../../../worktree/execution-hosts/use-route-capability'
import {
  AGENT_SESSION_PHONE_ATTACHMENTS_RUNTIME_CAPABILITY,
  AGENT_SESSION_QUESTION_ANSWER_ATTACHMENTS_RUNTIME_CAPABILITY
} from '#shared/agent-session/capabilities/agent-session-runtime-capabilities'

export function useMobileNativeChatPromptCards({
  terminal,
  structured,
  onSendResolved
}: {
  terminal: Parameters<typeof useMobileNativeChatPromptPresentation>[0]
  structured: Pick<
    ReturnType<typeof useMobileStructuredAgentSession>,
    | 'permission'
    | 'question'
    | 'respondPermission'
    | 'respondQuestion'
    | 'cancelPrompt'
    | 'turnId'
    | 'visualSource'
  > | null
  onSendResolved: () => void
}): Pick<
  MobileNativeChatController,
  | 'nativeChatPermission'
  | 'nativeChatQuestion'
  | 'nativeChatQuestionAttachTo'
  | 'nativeChatPromptKey'
  | 'handleNativeChatRespondPermission'
  | 'handleNativeChatQuestionAnswer'
  | 'handleNativeChatCancelPrompt'
  | 'collapseNativeChatPrompt'
  | 'nativeChatCollapsedPrompt'
> {
  const answerFiles = useOptionalRouteCapability(
    AGENT_SESSION_QUESTION_ANSWER_ATTACHMENTS_RUNTIME_CAPABILITY
  )
  const phoneUploads = useOptionalRouteCapability(
    AGENT_SESSION_PHONE_ATTACHMENTS_RUNTIME_CAPABILITY
  )
  const respond = useNativeChatAcceptedAction(
    structured?.respondPermission ?? (async () => false),
    onSendResolved
  )
  const respondInTerminal = useNativeChatAcceptedAction(terminal.respondPermission, onSendResolved)
  const cancel = useNativeChatAcceptedAction(
    structured?.cancelPrompt ?? (async () => false),
    onSendResolved
  )
  // Only a question folds: a structured permission keeps its card until it is answered.
  const shown = structured && !structured.permission ? structured.question : null
  const shownKey = shown ? mobileChatQuestionKey(shown) : null
  const [collapsedKey, setCollapsedKey] = useState<string | null>(null)
  const shownTitle = shown?.questions?.[0]?.question ?? shown?.question ?? ''
  const shownPrompt = shown?.prompt
  const shownDraftKey = shown?.draftKey
  // Answered elsewhere, stopped from the strip or the tab closed: its files' drafts go with it.
  const filesSession = structured?.visualSource?.sessionId
  const filesScope = shownPrompt && `${shownPrompt.itemId}:${shownPrompt.expectedRevision}`
  const filesCount = shown?.questions.length ?? 0
  useEffect(() => {
    if (!filesSession || !filesScope) {
      return
    }
    return () =>
      retireMobileNativeChatAskFiles({ sessionId: filesSession, scope: filesScope }, filesCount)
  }, [filesSession, filesScope, filesCount])
  const turnId = structured?.turnId
  const collapsedQuestion = useMemo<MobileNativeChatCollapsedPrompt | null>(
    () =>
      shownKey !== null && collapsedKey === shownKey
        ? {
            title: shownTitle,
            expand: () => setCollapsedKey(null),
            holdsInput: true,
            // The folded question keeps the composer away, so its Stop rides on the strip.
            ...(turnId
              ? {
                  stop: async () => {
                    const accepted = await cancel(shownPrompt)
                    if (accepted) {
                      dropMobileNativeChatPromptDraft(shownDraftKey)
                    }
                    return accepted
                  }
                }
              : {})
          }
        : null,
    [collapsedKey, shownKey, shownTitle, shownPrompt, shownDraftKey, turnId, cancel]
  )
  const presentation = useMobileNativeChatPromptPresentation({
    ...terminal,
    respondPermission: respondInTerminal
  })
  return {
    nativeChatPermission: structured ? structured.permission : presentation.permission,
    nativeChatQuestion: structured ? structured.question : null,
    // Files upload to the chat's store, which takes them from a phone and on an answer only on newer hosts.
    nativeChatQuestionAttachTo:
      answerFiles && phoneUploads ? (structured?.visualSource ?? null) : null,
    nativeChatPromptKey: structured ? null : presentation.occurrenceKey,
    handleNativeChatRespondPermission: structured ? respond : presentation.respondPermission,
    handleNativeChatQuestionAnswer: structured?.respondQuestion,
    // A card's X stops its turn; a Pi dialog can open with no turn running, and then nothing can.
    handleNativeChatCancelPrompt: structured?.turnId ? cancel : undefined,
    collapseNativeChatPrompt: structured
      ? shownKey === null
        ? undefined
        : () => setCollapsedKey(shownKey)
      : presentation.permission && approvalHoldsComposer(presentation.permission)
        ? undefined
        : presentation.collapsePrompt,
    nativeChatCollapsedPrompt: structured ? collapsedQuestion : presentation.collapsed
  }
}
