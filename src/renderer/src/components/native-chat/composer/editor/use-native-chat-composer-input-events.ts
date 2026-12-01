import { useLayoutEffect, useMemo, type Dispatch, type SetStateAction } from 'react'
import { isComposerEmptyForJustQueuedEnter } from '../../../../../../shared/native-chat/input/composer/native-chat-just-queued-enter-steer'
import type { useImeEnterGestureOwnership } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import type { NativeChatPickerItem } from '../../../../../../shared/native-chat/input/composer/native-chat-picker-items'
import type { NativeChatComposerAttachments } from '../../attachments/chips/native-chat-composer-attachment-contract'
import type { NativeChatComposerRecall } from '../../drafts/native-chat-sent-prompt-history'
import type { NativeChatJustQueuedEnterSteer } from '../../queue/use-native-chat-just-queued-enter-steer'
import type { useNativeChatComposerMentions } from '../../native-chat-composer-room'
import type { useNativeChatComposerCommandPicker } from '../pickers/use-native-chat-composer-command-picker'
import type { NativeChatComposerSendIntent } from '../submit/native-chat-composer-send-intent'
import type { NativeChatComposerGoalMode } from '../submit/use-native-chat-composer-submit'
import { useNativeChatComposerKeyDown } from './use-native-chat-composer-keydown'
import { useNativeChatDraftEvents } from './use-native-chat-draft-events'

/** Bind composer keyboard, draft, and IME handlers alongside just-queued Enter disarming. */
export function useNativeChatComposerInputEvents(args: {
  draftScopeKey: string
  draft: string
  setDraft: Dispatch<SetStateAction<string>>
  setCaret: Dispatch<SetStateAction<number>>
  activeSuggestion: number
  setActiveSuggestion: Dispatch<SetStateAction<number>>
  editSessionActive: boolean
  goalMode: NativeChatComposerGoalMode
  launchPromptActive: boolean
  disabled: boolean
  isDictating: boolean
  imeEnterGesture: ReturnType<typeof useImeEnterGestureOwnership>
  justQueuedEnter: NativeChatJustQueuedEnterSteer | undefined
  mentions: ReturnType<typeof useNativeChatComposerMentions>
  picker: ReturnType<typeof useNativeChatComposerCommandPicker>['picker']
  orcaCommands: ReturnType<typeof useNativeChatComposerCommandPicker>['orcaCommands']
  attachments: Pick<
    NativeChatComposerAttachments,
    'imageAttachments' | 'pastedTextSaving' | 'flushPendingAttachments'
  >
  recall: NativeChatComposerRecall | undefined
  chooseEditItem: (item: NativeChatPickerItem) => void
  dispatchPickerCommand: (item: Extract<NativeChatPickerItem, { kind: 'command' }>) => void
  interrupt: (() => void) | undefined
  send: (intent?: NativeChatComposerSendIntent) => void
  steerHead: (() => boolean) | undefined
  chordSteersHead: boolean
  flushDraftAppends: () => void
}) {
  const {
    activeSuggestion,
    attachments,
    chordSteersHead,
    chooseEditItem,
    disabled,
    dispatchPickerCommand,
    draft,
    draftScopeKey,
    editSessionActive,
    flushDraftAppends,
    goalMode,
    imeEnterGesture,
    interrupt,
    isDictating,
    justQueuedEnter,
    launchPromptActive,
    mentions,
    orcaCommands,
    picker,
    recall,
    send,
    setActiveSuggestion,
    setCaret,
    setDraft,
    steerHead
  } = args

  const pickerOpen = mentions.autocomplete.mode !== 'none'
  const hasImageAttachments = attachments.imageAttachments.length > 0
  const composerEmptyForJustQueued = isComposerEmptyForJustQueuedEnter({
    draft,
    hasAttachments: hasImageAttachments || attachments.pastedTextSaving,
    pickerOpen,
    editSessionActive,
    goalModeActive: goalMode.active,
    launchPromptActive,
    disabled,
    isDictating
  })

  useLayoutEffect(() => {
    if (!composerEmptyForJustQueued) {
      justQueuedEnter?.disarm()
    }
  }, [composerEmptyForJustQueued, justQueuedEnter])

  useLayoutEffect(
    () => () => {
      justQueuedEnter?.disarm()
    },
    [draftScopeKey, justQueuedEnter]
  )

  const fieldImeEnterGesture = useMemo(
    () => ({
      ...imeEnterGesture,
      setComposing: (active: boolean) => {
        if (active && !editSessionActive) {
          justQueuedEnter?.disarm()
        }
        imeEnterGesture.setComposing(active)
      }
    }),
    [editSessionActive, imeEnterGesture, justQueuedEnter]
  )

  const onKeyDown = useNativeChatComposerKeyDown({
    autocomplete: mentions.autocomplete,
    mentionFiles: mentions.mentionFiles,
    completeMention: mentions.chooseMention,
    mentionKey: mentions.handleKey,
    activeSuggestion,
    draft,
    recall: editSessionActive ? undefined : recall,
    isComposing: imeEnterGesture.isComposing,
    completePickerItem: editSessionActive
      ? chooseEditItem
      : goalMode.interceptPick(picker.completeItem),
    dispatchPickerCommand: editSessionActive
      ? chooseEditItem
      : goalMode.interceptPick(orcaCommands.interceptPick(dispatchPickerCommand)),
    dismissPicker: picker.dismiss,
    interrupt,
    send,
    hasAttachments: hasImageAttachments,
    ...(!editSessionActive && steerHead ? { steerHead } : {}),
    chordSteersHead,
    ...(!editSessionActive && composerEmptyForJustQueued && justQueuedEnter
      ? { steerJustQueued: justQueuedEnter.trigger }
      : {}),
    setActiveSuggestion: picker.navigateSuggestion,
    setDraft,
    setCaret
  })

  const draftEvents = useNativeChatDraftEvents({
    draft,
    setDraft,
    setCaret,
    setActiveSuggestion,
    handleDraftOrCaretChange: picker.handleDraftOrCaretChange,
    flushDraftAppends,
    flushPendingAttachments: attachments.flushPendingAttachments,
    onUserEdit: editSessionActive ? undefined : justQueuedEnter?.disarm
  })

  return { onKeyDown, imeEnterGesture: fieldImeEnterGesture, draftEvents }
}
