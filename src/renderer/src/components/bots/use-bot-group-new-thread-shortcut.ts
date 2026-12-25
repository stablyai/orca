// Starts the room's new thread through the app keyboard router: only from inside the room,
// never a portaled layer or a key an IME owns.
import { useCallback, useEffect, type RefObject } from 'react'
import { toast } from 'sonner'
import { startBotGroupThread } from '@/lib/bot-group-catalog'
import { useAppStore } from '@/store'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { textFieldClaimsActionKey } from '@/lib/keyboard/text-field-shortcut-policy'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { keybindingMatchesAction } from '../../../../shared/keybindings/matching'
import { textInputOwnsComposition } from '../../../../shared/keybindings/text-input-shortcut-policy'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { botErrorMessage } from './bot-presentation'

export function useBotGroupRoomNewThreadShortcut(
  root: RefObject<HTMLDivElement | null>,
  group: BotGroup | null | undefined,
  active: boolean
): void {
  const newThread = useCallback(() => {
    if (!group) {
      return
    }
    void startBotGroupThread(group).catch((error: unknown) => toast.error(botErrorMessage(error)))
  }, [group])
  useBotGroupNewThreadShortcut(root, Boolean(group) && active, newThread)
}

export function useBotGroupNewThreadShortcut(
  root: RefObject<HTMLDivElement | null>,
  enabled: boolean,
  onNewThread: () => void
): void {
  const newThread = useLatestHandler(onNewThread)
  useEffect(() => {
    if (!enabled) {
      return
    }
    const platform = getShortcutPlatform()
    const onKeyDown = (event: KeyboardEvent): void => {
      const node = root.current
      const target = event.target
      if (
        event.defaultPrevented ||
        isImeOwnedKeyboardEvent(event) ||
        !node ||
        !(target instanceof Node) ||
        !node.contains(target)
      ) {
        return
      }
      const keybindings = useAppStore.getState().keybindings
      if (!keybindingMatchesAction('botGroup.newThread', event, platform, keybindings)) {
        return
      }
      // The prompt keeps composition, text-producing and editing keys, as with global shortcuts.
      if (
        textInputOwnsComposition(event) ||
        textFieldClaimsActionKey(event, 'botGroup.newThread')
      ) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) {
        newThread()
      }
    }
    addAppKeyListener('keydown', onKeyDown)
    return () => removeAppKeyListener('keydown', onKeyDown)
  }, [enabled, newThread, root])
}
