import { useEffect, useMemo } from 'react'
import type { AskPrompt } from '../../../../../../src/shared/native-chat/input/questions/native-chat-ask-types'
import {
  type TerminalAskWait,
  claimMobileNativeChatPromptDraft,
  mobileNativeChatPromptDraftKey,
  retireMobileNativeChatPromptDrafts
} from './mobile-native-chat-prompt-drafts'
import { useMobileNativeChatPromptDismiss } from './use-mobile-native-chat-prompt-dismiss'

// Keep answered/collapsed asks across view toggles and remounts until an observed prompt supersedes them.
export function useMobileNativeChatAskDismiss(args: {
  ask: AskPrompt | null
  /** The host wait's start for a status-backed ask; null for a transcript-only one. */
  startedAt: number | null
  /** Only a live wait can claim an unsent draft. */
  draftWait: TerminalAskWait | null
  scopeKey: string | null
  sessionId: string | null
  sessionKey: string | null
  observing: boolean
  /** False while the tab's agent status is missing, so no ask doesn't mean the question is over. */
  statusKnown: boolean
  dismissAsync?: () => void
}): {
  askKey: string | null
  showAsk: boolean
  /** The collapsed ask, shown as a strip above the composer. */
  collapsedAsk: { title: string; expand: () => void } | null
  dismissAsk: () => void
  collapseAsk: () => void
} {
  const card = useMemo(
    () => (args.ask ? { kind: 'question' as const, prompt: args.ask } : null),
    [args.ask]
  )
  const dismiss = useMobileNativeChatPromptDismiss({ ...args, kind: 'ask', card })
  const { observing, scopeKey, sessionId, draftWait, statusKnown } = args
  const { content } = dismiss
  useEffect(() => {
    if (observing && scopeKey !== null && (statusKnown || content !== null)) {
      retireMobileNativeChatPromptDrafts(scopeKey, () =>
        content === null ? [] : [mobileNativeChatPromptDraftKey(scopeKey, sessionId, content)]
      )
    }
  }, [observing, statusKnown, scopeKey, sessionId, content])
  useEffect(() => {
    if (observing && scopeKey !== null && content !== null && draftWait !== null) {
      claimMobileNativeChatPromptDraft(
        mobileNativeChatPromptDraftKey(scopeKey, sessionId, content),
        draftWait
      )
    }
  }, [observing, scopeKey, sessionId, content, draftWait])
  return {
    askKey: args.ask?.replyAsMessage
      ? JSON.stringify([args.scopeKey, args.sessionKey, dismiss.content])
      : dismiss.content,
    showAsk: dismiss.showPrompt,
    collapsedAsk:
      dismiss.collapsed && args.ask
        ? { title: args.ask.questions[0]?.question ?? '', expand: dismiss.expandPrompt }
        : null,
    dismissAsk:
      args.ask?.replyAsMessage && args.dismissAsync ? args.dismissAsync : dismiss.dismissPrompt,
    collapseAsk: dismiss.collapsePrompt
  }
}
