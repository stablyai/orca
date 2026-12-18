import { useCallback, useEffect, useMemo, type RefObject } from 'react'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { isEditableTarget } from '@/lib/text-input/focus/editable-target'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { useAppStore } from '@/store'
import { keybindingMatchesAction } from '../../../../../../shared/keybindings/matching'
import {
  shortcutProducesText,
  textInputOwnsComposition
} from '../../../../../../shared/keybindings/text-input-shortcut-policy'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import type { NativeChatMessageListHandle } from '../../messages/actions/use-native-chat-reveal-latest'
import { NATIVE_CHAT_SUBAGENT_SHEET_ATTRIBUTE } from '../../subagents/native-chat-open-subagent'
import {
  collectAssistantResponseTargets,
  resolveAssistantResponseJumpTarget,
  type AssistantResponseJumpDirection,
  type AssistantResponseVirtualItem
} from './native-chat-assistant-response-navigation'
import { nativeChatTranscriptSlotRow } from './use-native-chat-rail-jump-landing'

export function useNativeChatAssistantResponseJump({
  slots,
  virtualItems,
  scrollRef,
  activeJumpMessageId,
  jumpToMessage
}: {
  slots: readonly NativeChatTranscriptSlot[]
  virtualItems: readonly AssistantResponseVirtualItem[]
  scrollRef: RefObject<HTMLElement | null>
  activeJumpMessageId: string | null
  jumpToMessage: (messageId: string) => void
}): (direction: AssistantResponseJumpDirection) => boolean {
  const targets = useMemo(() => collectAssistantResponseTargets(slots), [slots])

  return useCallback(
    (direction: AssistantResponseJumpDirection): boolean => {
      const scrollRoot = scrollRef.current
      if (!scrollRoot) {
        return false
      }
      const rootTop = scrollRoot.getBoundingClientRect().top
      const target = resolveAssistantResponseJumpTarget({
        targets,
        direction,
        scrollTop: scrollRoot.scrollTop,
        clientHeight: scrollRoot.clientHeight,
        scrollHeight: scrollRoot.scrollHeight,
        virtualItems,
        rowTopOffset: (slotIndex) => {
          const row = nativeChatTranscriptSlotRow(scrollRoot, slotIndex)
          return row ? row.getBoundingClientRect().top - rootTop : null
        },
        activeJumpMessageId
      })
      if (!target) {
        return false
      }
      jumpToMessage(target.messageId)
      return true
    },
    [activeJumpMessageId, jumpToMessage, scrollRef, targets, virtualItems]
  )
}

export function useNativeChatAssistantResponseShortcuts(
  enabled: boolean,
  rootRef: RefObject<HTMLElement | null>,
  transcriptRef: RefObject<Pick<NativeChatMessageListHandle, 'jumpAssistantResponse'> | null>
): void {
  useEffect(() => {
    if (!enabled) {
      return
    }
    const platform = getShortcutPlatform()
    const onKeyDown = (event: KeyboardEvent): void => {
      const root = rootRef.current
      const target = event.target
      if (
        event.defaultPrevented ||
        isImeOwnedKeyboardEvent(event) ||
        textInputOwnsComposition(event) ||
        !root ||
        !(target instanceof Node) ||
        !root.contains(target) ||
        root.querySelector(`[${NATIVE_CHAT_SUBAGENT_SHEET_ATTRIBUTE}]`)
      ) {
        return
      }
      const keybindings = useAppStore.getState().keybindings
      const direction: AssistantResponseJumpDirection | null = keybindingMatchesAction(
        'chat.previousAssistantResponse',
        event,
        platform,
        keybindings
      )
        ? 'previous'
        : keybindingMatchesAction('chat.nextAssistantResponse', event, platform, keybindings)
          ? 'next'
          : null
      if (direction === null) {
        return
      }
      // Printable rebound chords still type inside editable fields instead of hijacking input.
      if (shortcutProducesText(event, platform) && isEditableTarget(target)) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) {
        transcriptRef.current?.jumpAssistantResponse?.(direction)
      }
    }
    addAppKeyListener('keydown', onKeyDown)
    return () => removeAppKeyListener('keydown', onKeyDown)
  }, [enabled, rootRef, transcriptRef])
}
