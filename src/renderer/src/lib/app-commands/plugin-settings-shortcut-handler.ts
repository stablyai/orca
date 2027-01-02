import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { isModalBackdropShown } from '@/lib/overlay-interaction/visible-overlay'
import {
  isEditableTarget,
  isFileSearchInputTarget,
  isNativeChatPromptTarget
} from '@/lib/text-input/focus/editable-target'

export function createPluginsSettingsShortcutHandler(
  target: EventTarget | null | undefined,
  claim: () => boolean
): () => boolean {
  return () => {
    // Why: rich-text editors use Mod+Shift+X for strikethrough.
    if (
      isPairedWebClientWindow() ||
      (isEditableTarget(target ?? null) &&
        !isNativeChatPromptTarget(target ?? null) &&
        !isFileSearchInputTarget(target ?? null))
    ) {
      return false
    }
    // Why: a modal covers the window, so the shortcut must not navigate behind it.
    if (isModalBackdropShown()) {
      return false
    }
    return claim()
  }
}
