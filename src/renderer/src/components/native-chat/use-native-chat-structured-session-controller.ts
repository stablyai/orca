import { useRef } from 'react'
import type { useNativeChatProvisionalLaunch } from './host-access/use-native-chat-provisional-launch'
import { useStructuredAgentSession } from './session/structured/use-structured-agent-session'
import type { NativeChatStructuredViewProps } from './native-chat-view-types'
import { structuredAgentSessionDraftScopeKey } from '@/store/native-chat/drafts/native-chat-draft-scope'
import { useNativeChatQuestionAnswerDraftCleanup } from './prompts/native-chat-question-answer-draft'
import { nativeChatQueueFollowUps } from '../../../../shared/native-chat/input/composer/native-chat-follow-up-behavior'
import { botQueueFollowUps } from '../../../../shared/bots/settings/bot-follow-up-behavior'
import { useBotForChat } from '@/lib/bots/workspaces/bot-workspace'
import { useNativeChatTabVisualOwner } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import type { NativeChatComposerHandle } from '@/store/native-chat/mounted-composers/native-chat-composer-handle'
import { chatPaneKey } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useNativeChatRewindHost } from './messages/actions/use-native-chat-rewind-host'
import {
  structuredAgentSessionHostExecutionArgs,
  useStructuredAgentSessionHostExecution
} from '@/components/native-chat/session/status/structured-agent-session-status-hooks'

export function useNativeChatStructuredSessionController(
  props: Omit<NativeChatStructuredViewProps, 'mode'>,
  provisionalLaunch: ReturnType<typeof useNativeChatProvisionalLaunch>
) {
  // The host's own word on whether the provider child has answered startup yet.
  const hostExecution = useStructuredAgentSessionHostExecution(props.sessionId, props.target)
  const activeAgent = hostExecution.agent ?? props.agent
  const activeProps = activeAgent === props.agent ? props : { ...props, agent: activeAgent }
  const paneKey = chatPaneKey(props.sessionId)
  const isBotChat =
    useBotForChat(useNativeChatTabVisualOwner(props.target, props.sessionId, props.tabId)) !== null
  // Chat-wide preference, or the bots' own in a bot's chat; an alternate send flips it for one message.
  const queueFollowUps = useAppStoreKey('settings', (settings) =>
    isBotChat ? botQueueFollowUps(settings) : nativeChatQueueFollowUps(settings)
  )
  const composerRef = useRef<NativeChatComposerHandle>(null)
  // Paste target while a question card replaces the composer.
  const questionAnswerInputRef = useRef<HTMLTextAreaElement>(null)
  const { rewindHost, focusComposer } = useNativeChatRewindHost(activeProps, composerRef)
  const controller = useStructuredAgentSession({
    ...activeProps,
    // Why: Stop and a queued card's Edit give text back to the conversation's draft, as the composer keeps it.
    composerScopeKey: structuredAgentSessionDraftScopeKey(props.sessionId),
    queueFollowUps,
    ...structuredAgentSessionHostExecutionArgs(hostExecution),
    rewind: rewindHost,
    transportEnabled: provisionalLaunch.transportEnabled,
    ...(provisionalLaunch.launch ? { launch: provisionalLaunch.launch } : {})
  })
  useNativeChatQuestionAnswerDraftCleanup(props.sessionId, controller)
  return { hostExecution, paneKey, composerRef, questionAnswerInputRef, focusComposer, controller }
}
