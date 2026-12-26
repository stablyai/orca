import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { pasteNativeChatPlainTextOnMacChord } from '@/components/native-chat/paste/native-chat-plain-text-paste-chord'
import type { NativeChatComposerHandle } from '@/store/native-chat/mounted-composers/native-chat-composer-handle'
import {
  shouldFocusNativeChatComposerFromEditingKey,
  shouldFocusNativeChatInputForPaste,
  shouldRedirectNativeChatTyping,
  type KeyboardRedirectEvent
} from '@/lib/text-input/focus/native-chat-typing-redirect'

type NativeChatRootKeyEvent = KeyboardRedirectEvent & {
  preventDefault: () => void
  stopPropagation: () => void
}

export function routeNativeChatRootKeyToInput(
  event: NativeChatRootKeyEvent,
  composer: NativeChatComposerHandle | null,
  questionAnswerInput: HTMLInputElement | HTMLTextAreaElement | null
): void {
  // A focused transcript, raw panel or code box owns Space paging; typing elsewhere still reaches the composer.
  if (
    event.key === ' ' &&
    event.target instanceof HTMLElement &&
    event.target.matches(
      '[data-native-chat-scroll], [data-native-chat-raw-panel], [data-native-chat-code-content]'
    ) &&
    event.target.ownerDocument.activeElement === event.target
  ) {
    return
  }
  // Editing keys outside inputs focus the composer without inserting text.
  if (shouldFocusNativeChatComposerFromEditingKey(event)) {
    composer?.focus()
    return
  }
  const platform = getShortcutPlatform()
  if (shouldFocusNativeChatInputForPaste(event, platform)) {
    ;(composer ?? questionAnswerInput)?.focus()
    pasteNativeChatPlainTextOnMacChord(event)
    return
  }
  if (!shouldRedirectNativeChatTyping(event, platform === 'darwin')) {
    return
  }
  // Let Chromium deliver the first character or IME composition to the newly focused editor.
  if (composer?.focus()) {
    event.stopPropagation()
  }
}
