import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { readBots, readBotsEnabled } from '@/lib/bot-catalog'
import { textFieldClaimsActionKey } from '@/lib/keyboard/text-field-shortcut-policy'
import {
  isEditableTarget,
  isNativeChatPaneTarget,
  isNativeChatPromptTarget
} from '@/lib/text-input/focus/editable-target'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { useAppStore } from '@/store/index'
import type { KeybindingActionId } from '#shared/keybindings/types'
import { findBotByWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import { botNewChatLaunch } from './use-bot-new-chat-launch'

function textFieldBlocksBotNewSideChat(event: KeyboardEvent): boolean {
  if (!isEditableTarget(event.target)) {
    return false
  }
  // Allow only prompt editors inside a native chat pane; exclude other text inputs such as item comments.
  if (!isNativeChatPromptTarget(event.target) || !isNativeChatPaneTarget(event.target)) {
    return true
  }
  return textFieldClaimsActionKey(event, 'bot.newSideChat')
}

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
    textFieldBlocksBotNewSideChat(event) ||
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
  botNewChatLaunch(bot, activeWorktreeId).startSideChat(bot.agent)
  return true
}
