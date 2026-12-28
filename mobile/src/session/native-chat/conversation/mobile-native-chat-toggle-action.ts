import { MessageSquare, SquareTerminal } from 'lucide-react-native'
import type { ActionSheetAction } from '../../../components/sheets/ActionSheetModal'
import type { Translate } from '../../../i18n/mobile-i18n'
import { resolveMobileNativeChat, type MobileNativeChatTab } from './mobile-native-chat-eligibility'

type ToggleTab = MobileNativeChatTab & {
  id: string
  terminal: string | null
}

function togglePresentation(isChat: boolean, t: Translate) {
  return {
    label: isChat
      ? t('session.nativeChatToggleAction.switchToTerminalView', 'Switch to terminal')
      : t('session.nativeChatToggleAction.switchToChatView', 'Switch to chat'),
    icon: isChat ? SquareTerminal : MessageSquare
  }
}

export function mobileAgentViewSwitch(args: {
  tab: ToggleTab
  terminalHandle: string | null
  isChat: boolean
  nativeChatTranscriptIsLocalReadable: boolean
  t: Translate
}) {
  const { tab, terminalHandle, isChat } = args
  if (!terminalHandle || tab.terminal !== terminalHandle) {
    return null
  }
  const chat = resolveMobileNativeChat(tab, args.nativeChatTranscriptIsLocalReadable)
  if (!chat || !['claude', 'opencode', 'opencode2'].includes(chat.agent)) {
    return null
  }
  // A remembered session may outlive the program in this pane. Always let a reader go back.
  const status = tab.agentStatus
  if (
    !isChat &&
    (!chat.sessionLive ||
      !chat.sessionId ||
      !chat.agentConfirmed ||
      !status ||
      status.resumeRetired ||
      status.restoredUnconfirmed ||
      status.paneSleep ||
      (status.terminalHandle && status.terminalHandle !== terminalHandle))
  ) {
    return null
  }
  return { ...togglePresentation(isChat, args.t), chat }
}

export function getMobileNativeChatToggleActions(args: {
  terminalHandle: string | null
  tabs: readonly ToggleTab[]
  isTabChatView: (tabId: string) => boolean
  nativeChatTranscriptIsLocalReadable: boolean
  onToggle: (tabId: string) => void
  t: Translate
}): ActionSheetAction[] {
  const { terminalHandle, tabs, isTabChatView, onToggle } = args
  const tab = terminalHandle
    ? tabs.find((candidate) => candidate.terminal === terminalHandle)
    : null
  if (!tab || !resolveMobileNativeChat(tab, args.nativeChatTranscriptIsLocalReadable)) {
    return []
  }
  const isChat = isTabChatView(tab.id)
  return [
    {
      id: 'toggleChatView',
      ...togglePresentation(isChat, args.t),
      onPress: () => {
        onToggle(tab.id)
      }
    }
  ]
}
