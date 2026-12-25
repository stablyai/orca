import {
  openShownBotHome,
  readShownBot,
  startShownBotSideChat,
  stepShownBotChat,
  type ShownBot
} from '@/components/bots/chats/bot-chat-shortcuts'
import { readLivePaletteScope } from '@/components/worktree-jump/state/live-palette-scope'
import { readBotsEnabled } from '@/lib/bot-catalog'
import { hasVisibleOverlay, isModalBackdropShown } from '@/lib/overlay-interaction/visible-overlay'
import { useAppStore } from '@/store/index'
import type { KeybindingActionId } from '../../../../shared/keybindings/types'

type Claim = (actionId: KeybindingActionId, run: () => void) => boolean

/** Off a bot's page the chat commands leave the key alone; Search bots works anywhere bots are on. */
export function createBotCommandHandlers(
  claim: Claim,
  floatingWorkspaceFocused: boolean
): [KeybindingActionId, () => boolean][] {
  const onShownBot =
    (actionId: KeybindingActionId, run: (shown: ShownBot) => void) => (): boolean => {
      if (
        useAppStore.getState().activeModal !== 'none' ||
        floatingWorkspaceFocused ||
        hasVisibleOverlay({ ignoreMatches: '[role="listbox"], [role="menu"]' })
      ) {
        return false
      }
      const shown = readShownBot()
      return shown ? claim(actionId, () => run(shown)) : false
    }
  const searchBots = (): boolean => {
    const { activeModal, openModal, closeModal } = useAppStore.getState()
    const paletteOpen = activeModal === 'worktree-palette'
    if (
      !readBotsEnabled() ||
      (!paletteOpen && (activeModal !== 'none' || isModalBackdropShown()))
    ) {
      return false
    }
    return claim('bot.search', () => {
      if (paletteOpen && readLivePaletteScope() === 'bots') {
        closeModal()
      } else {
        openModal('worktree-palette', { floatingWorkspaceFocused, scope: 'bots' })
      }
    })
  }
  return [
    ['bot.newSideChat', onShownBot('bot.newSideChat', startShownBotSideChat)],
    ['bot.openHome', onShownBot('bot.openHome', openShownBotHome)],
    ['bot.search', searchBots],
    [
      'botChat.navigateUp',
      onShownBot('botChat.navigateUp', (shown) => stepShownBotChat(shown, -1))
    ],
    [
      'botChat.navigateDown',
      onShownBot('botChat.navigateDown', (shown) => stepShownBotChat(shown, 1))
    ]
  ]
}
