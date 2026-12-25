import { readNativeChatComposerDraft } from '../../drafts/native-chat-composer-draft-store'
import type {
  NativeChatSendClassification,
  SlashCommandSuggestion
} from '../../../../../../shared/native-chat/input/commands/native-chat-slash-commands'
import { localizeSlashCommandDescription } from '../../composer/pickers/native-chat-slash-command-descriptions'
import {
  nativeChatCatalogConversationCommands,
  nativeChatConversationButtonsDisabled,
  runNativeChatConversationCommand
} from '../../composer/controls/native-chat-conversation-actions'
import { captureNativeChatEditDraftDestination } from '../../drafts/native-chat-composer-draft-memory'
import { useNativeChatPickerCommandDispatch } from '../../composer/pickers/use-native-chat-picker-command-dispatch'
import {
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  type ForwardedRef,
  type RefObject
} from 'react'
import { useLatestHandler } from '@/lib/use-latest-handler'
import type { AgentType } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { NativeChatPickerItem } from '../../../../../../shared/native-chat/input/composer/native-chat-picker-items'
import { prepareQueuedMessageEditText } from '../../../../../../shared/native-chat/input/queued-messages/queued-message-edit-command'
import { translate } from '@/i18n/i18n'
import { registerDictationComposerTarget } from '../../../dictation/dictation-insertion-target'
import { useSendAfterDictation } from '../../../dictation/use-dictation-queued-send'
import { insertNativeChatComposerDraftText } from '../../drafts/native-chat-composer-draft-insertion'
import { structuredAgentSessionDraftScopeKey } from '../../drafts/native-chat-draft-scope'
import { sendUnshownChatDraft } from '../../composer/submit/send-unshown-chat-draft'
import { registerNativeChatComposerDestination } from '../../composer/focus/native-chat-composer-destination'
import {
  textAfterPickedCommand,
  type NativeChatComposerInput
} from '../../composer/editor/native-chat-composer-input'
import type { NativeChatComposerSendIntent } from '../../composer/submit/native-chat-composer-send-intent'
import type {
  NativeChatComposerProps,
  NativeChatComposerHandle
} from '../../composer/native-chat-composer-types'
import type { NativeChatStructuredComposerTransport } from '../../composer/submit/native-chat-structured-composer-transport'

export function useNativeChatComposerEditSession({
  editSession,
  root,
  handle,
  ref,
  draftScopeKey,
  agent,
  structuredTransport,
  sendStructured,
  ptyCommandRouting,
  setNotice,
  disabled,
  sendHeld,
  submission,
  peekSendClassification,
  completeItem,
  agentCommands
}: {
  editSession: NativeChatComposerProps['editSession']
  root: RefObject<HTMLDivElement | null>
  handle: RefObject<NativeChatComposerHandle | null>
  /** The composer's own ref: its handle plus `submit`, which sends as Enter does. */
  ref: ForwardedRef<NativeChatComposerHandle>
  draftScopeKey: string
  agent: AgentType
  structuredTransport: NativeChatStructuredComposerTransport | undefined
  sendStructured: (text: string) => void
  ptyCommandRouting: Parameters<typeof useNativeChatPickerCommandDispatch>[0] & {
    textareaRef: RefObject<NativeChatComposerInput | null>
  }
  setNotice: (text: string) => void
  disabled: boolean
  sendHeld: boolean
  /** Enter's send, and whether Enter would deliver the draft to the agent as a message rather than run it as a command. */
  submission: {
    send: (intent?: NativeChatComposerSendIntent) => void
    messageDelivery: boolean
    /** A goal is being set: it takes no images, so no notes either. */
    goalActive?: boolean
  }
  peekSendClassification: (draft: string) => NativeChatSendClassification
  completeItem: (item: NativeChatPickerItem) => void
  agentCommands: readonly SlashCommandSuggestion[]
}) {
  const sessionCommands = structuredTransport?.sessionCommands
  const hostSetsGoals = structuredTransport?.threadGoal !== undefined
  const hostSetsInteractionMode =
    structuredTransport?.optionSnapshot.some((entry) => entry.id === 'interactionMode') === true
  const opensMcpPanel = structuredTransport?.mcpPanel !== undefined
  const acceptsText = useMemo(
    () =>
      prepareQueuedMessageEditText(
        agent,
        sessionCommands,
        hostSetsGoals,
        hostSetsInteractionMode,
        opensMcpPanel
      ),
    [agent, sessionCommands, hostSetsGoals, hostSetsInteractionMode, opensMcpPanel]
  )
  const isEditing = editSession !== undefined
  useLayoutEffect(() => {
    if (root.current && handle.current) {
      return registerNativeChatComposerDestination(root.current, handle, !isEditing, draftScopeKey)
    }
    return undefined
  }, [isEditing, root, handle, draftScopeKey])

  useLayoutEffect(() => {
    const element = root.current
    if (!element) {
      return
    }
    const destination = captureNativeChatEditDraftDestination(draftScopeKey)
    return registerDictationComposerTarget(
      element,
      (text, movedScopeKey) => {
        if (destination?.active === false) {
          return false
        }
        const focused = element.ownerDocument.activeElement
        const scope = destination?.scopeKey ?? movedScopeKey ?? draftScopeKey
        insertNativeChatComposerDraftText(scope, text, {
          // The mounted editor takes focus; don't pull it from a field the user moved to mid-dictation.
          draftOnly:
            !!focused && focused !== element.ownerDocument.body && !element.contains(focused),
          dictated: true
        })
        return true
      },
      draftScopeKey
    )
  }, [draftScopeKey, root])

  const refuseEditCommand = useCallback(
    (text: string): boolean => {
      if (!editSession || acceptsText(text)) {
        return false
      }
      setNotice(
        translate(
          'components.native-chat.queuedMessages.commandsUnsupported',
          "Commands can't be saved in a queued message."
        )
      )
      return true
    },
    [editSession, setNotice, acceptsText]
  )
  const sendUnshown = async (intent?: NativeChatComposerSendIntent): Promise<boolean> =>
    structuredTransport !== undefined &&
    structuredTransport.sendBlockedReason === undefined &&
    draftScopeKey === structuredAgentSessionDraftScopeKey(structuredTransport.sessionId) &&
    !disabled &&
    !submission.goalActive &&
    !intent?.alternate &&
    sendUnshownChatDraft(agent, structuredTransport)
  const sendOrQueue = useSendAfterDictation(root, submission.send, draftScopeKey, sendUnshown)
  const send = useCallback(
    (intent?: NativeChatComposerSendIntent) => {
      if (!editSession) {
        sendOrQueue(intent)
        return
      }
      if (!disabled && !sendHeld && editSession.canSave) {
        editSession.save()
      }
    },
    [disabled, editSession, sendHeld, sendOrQueue]
  )
  const submit = useLatestHandler(() => send())
  // Notes may send with the draft only when Enter would deliver it as a message, never run it as a command.
  const notesBlocked = useLatestHandler(
    (): 'unavailable' | 'images' | 'editing' | 'goal' | 'command' | null => {
      if (isEditing) {
        return 'editing'
      }
      // A message box that takes no input, or no images, has nowhere to put the marked copy.
      if (disabled) {
        return 'unavailable'
      }
      if (structuredTransport?.acceptsImages === false) {
        return 'images'
      }
      if (submission.goalActive) {
        return 'goal'
      }
      const text = readNativeChatComposerDraft(draftScopeKey).text
      return submission.messageDelivery &&
        (Boolean(structuredTransport) || peekSendClassification(text) !== 'command')
        ? null
        : 'command'
    }
  )
  // The pane's own handle object, so its identity changes only when that handle does.
  useImperativeHandle(ref, () => Object.assign(handle.current!, { submit, notesBlocked }))
  const chooseEditItem = useCallback(
    (item: Parameters<typeof completeItem>[0]) => {
      if (item.kind === 'command' && refuseEditCommand(`/${item.name}`)) {
        return
      }
      completeItem(item)
    },
    [completeItem, refuseEditCommand]
  )

  const { textareaRef } = ptyCommandRouting
  const dispatchPtyPickerCommand = useNativeChatPickerCommandDispatch(ptyCommandRouting)
  const dispatchPickerCommand = useCallback(
    (
      command: Parameters<typeof dispatchPtyPickerCommand>[0],
      options?: Parameters<typeof dispatchPtyPickerCommand>[1]
    ) => {
      // A send clears the whole draft, so with text past the command Enter completes it, as Tab does.
      if (textAfterPickedCommand(textareaRef.current, command).trim()) {
        completeItem(command)
      } else if (structuredTransport) {
        sendStructured(`/${command.name}`)
      } else {
        dispatchPtyPickerCommand(command, options)
      }
    },
    [textareaRef, completeItem, structuredTransport, sendStructured, dispatchPtyPickerCommand]
  )
  // The mouse buttons dispatch the catalog's clear/compact exactly as Enter on a pick does, but must prove the terminal line empty first.
  const runConversationCommand = useCallback(
    (name: string) =>
      runNativeChatConversationCommand(agentCommands, name, (command) =>
        dispatchPickerCommand(command, { preserveTerminalInput: true })
      ),
    [agentCommands, dispatchPickerCommand]
  )
  const conversationLabel = (name: string): string | undefined =>
    localizeSlashCommandDescription(
      name,
      agentCommands.find((entry) => entry.name === name)?.description
    )
  const catalogConversation = nativeChatCatalogConversationCommands(agentCommands)
  const draftSnapshot = readNativeChatComposerDraft(draftScopeKey)
  const conversationActions = {
    onClearConversation: catalogConversation.clear
      ? () => runConversationCommand('clear')
      : undefined,
    onCompactConversation: catalogConversation.compact
      ? () => runConversationCommand('compact')
      : undefined,
    clearConversationLabel: conversationLabel('clear'),
    compactConversationLabel: conversationLabel('compact'),
    disabled: nativeChatConversationButtonsDisabled({
      disabled,
      draft: draftSnapshot.text,
      hasAttachments: draftSnapshot.images.length > 0
    })
  }
  const fieldOverrides = editSession
    ? {
        editSession,
        isWorking: false,
        goalMode: undefined,
        sessionOptionsSurface: null,
        contextUsage: null,
        sessionOptionsPickerRequest: null,
        onChoosePickerItem: chooseEditItem,
        conversationActions: undefined
      }
    : { conversationActions }
  return { send, chooseEditItem, fieldOverrides, dispatchPickerCommand }
}
