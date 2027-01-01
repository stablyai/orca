import { useEffect, type RefObject } from 'react'
import type { TextInputInstance } from 'react-native'
import type { AskPrompt } from '#shared/native-chat/input/questions/native-chat-ask-types'
import {
  setMobileComposerFocused,
  useMobileComposerFocused
} from '../../composer/drafts/mobile-native-chat-draft-inputs'
import { useMobileNativeChatDraftHasText } from '../../composer/drafts/mobile-native-chat-draft-store'
import type { MobileChatPermission } from './mobile-native-chat-permission'
import type { MobileNativeChatCollapsedPrompt } from './MobileNativeChatPromptStrip'
import type { MobileChatQuestion } from './mobile-native-chat-question'
import type { AskDictation } from './MobileNativeChatAskOtherInput'
import { useMobileNativeChatPromptInputOwner } from './use-mobile-native-chat-prompt-input-owner'
import {
  activeMobileNativeChatPrompt,
  useMobilePromptTypingDeferral
} from './use-mobile-prompt-typing-deferral'
import { useMobileNativeChatWorkerApprovalSlot } from './MobileNativeChatWorkerApproval'
import type { MobileWorkerApprovals } from './use-mobile-worker-approvals'
import { useMobileNativeChatPromptCardState } from '../../transcript/messages/mobile-native-chat-prompt-card-state'

/** Coordinates prompt deferral while composing, worker approvals, input ownership, and error routing. */
export function useMobileNativeChatPromptSlot(
  composer: {
    sendSurfaceId: string
    composerScopeKey?: string | null
    draftKey: string | null
    hasAttachments: boolean
    micActive?: boolean
    micProcessing?: boolean
    askDictation?: AskDictation | null
  },
  prompt: {
    ask?: AskPrompt | null
    askKey?: string | null
    askRequiresTerminal: boolean
    permission?: MobileChatPermission | null
    promptKey?: string | null
    question?: MobileChatQuestion | null
    collapsedPrompt?: MobileNativeChatCollapsedPrompt | null
  },
  chat: {
    workerApprovals?: MobileWorkerApprovals
    sendErrorMessage?: string | null
    onDismissSendError?: () => void
  },
  inputRef: RefObject<Pick<TextInputInstance, 'blur'> | null> | undefined
) {
  const focused = useMobileComposerFocused(composer.composerScopeKey)
  const hasDraft = useMobileNativeChatDraftHasText(composer.draftKey)
  // Dictating into the card's own answer leaves the card up instead of handing the input back.
  const cardDictates = composer.askDictation?.activeQuestionKey != null
  const composerActive =
    focused ||
    hasDraft ||
    composer.hasAttachments ||
    (!cardDictates && (composer.micActive === true || composer.micProcessing === true))
  const active = activeMobileNativeChatPrompt({ surfaceId: composer.sendSurfaceId, ...prompt })
  const deferral = useMobilePromptTypingDeferral(
    active?.id ?? null,
    composerActive && !prompt.collapsedPrompt
  )
  const promptDeferred = !prompt.collapsedPrompt && deferral.deferred && active !== null
  const collapsed: MobileNativeChatCollapsedPrompt | null = prompt.collapsedPrompt
    ? {
        ...prompt.collapsedPrompt,
        // Clear both controller collapse and local typing deferral on a single tap.
        expand: () => {
          deferral.expand()
          prompt.collapsedPrompt?.expand()
        }
      }
    : promptDeferred
      ? { title: active.title, expand: () => deferral.expand() }
      : null
  const promptShown = !collapsed && (prompt.ask ?? prompt.permission ?? prompt.question) != null
  // Scope the card's shown/folded state to the question it renders (approvals and OMP's card never own a question row).
  const promptCardState = useMobileNativeChatPromptCardState({
    ask: prompt.ask,
    askRequiresTerminal: prompt.askRequiresTerminal,
    permission: prompt.permission,
    question: prompt.question,
    promptShown,
    collapsed
  })
  // The agent isn't waiting on a folded async question, so it holds back no worker approval or queued send.
  const foldedAsyncAsk = prompt.collapsedPrompt != null && prompt.ask?.replyAsMessage === true
  const chatHasPrompt =
    !foldedAsyncAsk &&
    (prompt.ask ?? prompt.permission ?? prompt.question ?? prompt.collapsedPrompt) != null
  const workerApproval = useMobileNativeChatWorkerApprovalSlot(
    chat.workerApprovals,
    chatHasPrompt,
    chat.onDismissSendError ? null : chat.sendErrorMessage,
    composerActive
  )
  const promptOwnsInput = useMobileNativeChatPromptInputOwner(
    {
      // A collapsed structured question still holds the input: the agent waits on that answer alone.
      promptShown: promptShown || !!collapsed?.holdsInput || workerApproval.card !== null,
      ask: prompt.ask,
      askRequiresTerminal: prompt.askRequiresTerminal,
      permission: prompt.permission,
      // A folded card has no mic on screen, so the composer shows the one that is running.
      micActive: composer.micActive && (!cardDictates || collapsed !== null),
      micProcessing: composer.micProcessing && (!cardDictates || collapsed !== null)
    },
    inputRef
  )
  // Hiding the composer with display: 'none' can drop onBlur on web/native, so clear focus explicitly.
  useEffect(() => {
    if (promptOwnsInput) {
      setMobileComposerFocused(composer.composerScopeKey, false)
    }
  }, [promptOwnsInput, composer.composerScopeKey])
  const onCard =
    promptOwnsInput && (!collapsed || workerApproval.card !== null) && !chat.onDismissSendError
  return {
    /** Names the card or strip shown now. */
    promptCardKey: [
      promptShown ? active?.id : null,
      collapsed ? 'strip' : null,
      workerApproval.card?.key,
      workerApproval.strip ? 'worker strip' : null
    ].join('\0'),
    collapsed,
    chatHasPrompt,
    promptShown,
    promptCardState,
    promptDeferred,
    promptOwnsInput,
    workerApproval,
    notice: onCard ? chat.sendErrorMessage : null,
    banner: onCard ? null : chat.sendErrorMessage
  }
}
