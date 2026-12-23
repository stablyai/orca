import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { keybindingMatchesAction } from '../../../../../../shared/keybindings/matching'
import {
  shortcutProducesText,
  textInputOwnsComposition
} from '../../../../../../shared/keybindings/text-input-shortcut-policy'
import { NATIVE_CHAT_SUBAGENT_SHEET_ATTRIBUTE } from '../../subagents/native-chat-open-subagent'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { isEditableTarget } from '@/lib/text-input/focus/editable-target'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { useAppStore } from '@/store'
import type { NativeChatSideChat } from './use-native-chat-side-chat'

/** 인자 없는 `/side`처럼 빈 사이드 챗을 연다; 이 채팅의 초안과 첨부는 건드리지 않는다. */
export function useNativeChatSideChatShortcut(
  pane: { isVisible: boolean; isFocusedGroup: boolean },
  rootRef: RefObject<HTMLElement | null>,
  sideChat: NativeChatSideChat | undefined,
  onError: (message: string | null) => void
): void {
  const enabled = pane.isVisible && pane.isFocusedGroup
  const latest = useRef({ sideChat, onError })
  useLayoutEffect(() => {
    latest.current = { sideChat, onError }
  })
  useEffect(() => {
    if (!enabled) {
      return
    }
    const platform = getShortcutPlatform()
    const onKeyDown = (e: KeyboardEvent): void => {
      const root = rootRef.current
      if (e.defaultPrevented || !root || !(e.target instanceof Node) || !root.contains(e.target)) {
        return
      }
      // IME 조합과, 리매핑된 키가 입력란에 글자를 치는 경우는 입력의 것이다.
      if (
        isImeOwnedKeyboardEvent(e) ||
        textInputOwnsComposition(e) ||
        (shortcutProducesText(e, platform) && isEditableTarget(e.target))
      ) {
        return
      }
      if (
        !keybindingMatchesAction('chat.sideChat', e, platform, useAppStore.getState().keybindings)
      ) {
        return
      }
      // 포크할 수 없는 채팅에서도 삼킨다: 이 키가 입력이나 전송으로 새지 않는다.
      e.preventDefault()
      e.stopPropagation()
      const { sideChat: current, onError: report } = latest.current
      // 서브에이전트 시트가 이 대화를 덮고 있으면 열지 않는다.
      if (e.repeat || !current || root.querySelector(`[${NATIVE_CHAT_SUBAGENT_SHEET_ATTRIBUTE}]`)) {
        return
      }
      void current.open('').then((result) => {
        if ('refused' in result && rootRef.current === root) {
          report(result.refused)
        }
      })
    }
    addAppKeyListener('keydown', onKeyDown)
    return () => removeAppKeyListener('keydown', onKeyDown)
  }, [enabled, rootRef])
}
