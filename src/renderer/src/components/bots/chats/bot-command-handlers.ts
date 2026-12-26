import {
  openShownBotHome,
  readShownBot,
  startShownBotSideChat,
  stepShownBotChat,
  type ShownBot
} from './bot-chat-shortcuts'
import { readLivePaletteBotScope } from '@/components/worktree-jump/state/live-palette-bot-scope'
import { readBotsEnabled } from '@/lib/bot-catalog'
import { hasVisibleOverlay, isModalBackdropShown } from '@/lib/overlay-interaction/visible-overlay'
import { useAppStore } from '@/store/index'
import type { KeybindingActionId } from '#shared/keybindings/types'

/** Off a bot's page the chat commands leave the key alone; Search bots works anywhere bots are on. */
export function createBotCommandHandlers(
  claim: (actionId: KeybindingActionId, run: () => void) => boolean,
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
      if (!paletteOpen) {
        openModal('worktree-palette', { floatingWorkspaceFocused, scope: 'bots' })
        return
      }
      // Null while the palette loads: reopening it then would drop what its loading field holds.
      const palette = readLivePaletteBotScope()
      if (palette?.scoped) {
        closeModal()
      } else {
        palette?.narrowToBots()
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
