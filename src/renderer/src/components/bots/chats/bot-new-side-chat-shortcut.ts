import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { readBots, readBotsEnabled } from '@/lib/bot-catalog'
import { textFieldClaimsActionKey } from '@/lib/keyboard/text-field-shortcut-policy'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { useAppStore } from '@/store/index'
import type { KeybindingActionId } from '#shared/keybindings/types'
import { findBotByWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import { startBotSideChat } from './use-bot-new-chat-launch'

export function handleBotNewSideChatShortcut(options: {
  event: KeyboardEvent
  activeWorktreeId: string
  floatingWorkspaceFocused: boolean
  matchTabShortcut: (actionId: KeybindingActionId) => boolean
  notifyTerminalCapture: (actionId: KeybindingActionId) => void
}): boolean {
  const {
    event,
    activeWorktreeId,
    floatingWorkspaceFocused,
    matchTabShortcut,
    notifyTerminalCapture
  } = options
  if (
    event.defaultPrevented ||
    event.repeat ||
    floatingWorkspaceFocused ||
    isImeOwnedKeyboardEvent(event) ||
    !matchTabShortcut('bot.newSideChat') ||
    textFieldClaimsActionKey(event, 'bot.newSideChat') ||
    !readBotsEnabled()
  ) {
    return false
  }
  const store = useAppStore.getState()
  if (store.activeModal !== 'none' || hasVisibleOverlay()) {
    return false
  }
  const bots = readBots()
  const hostId = getKnownExecutionHostIdForWorktree(store, activeWorktreeId) ?? undefined
  const bot = findBotByWorkspace(bots, activeWorktreeId, hostId)
  if (!bot) {
    return false
  }
  event.preventDefault()
  notifyTerminalCapture('bot.newSideChat')
  startBotSideChat(bot, activeWorktreeId)
  return true
}
