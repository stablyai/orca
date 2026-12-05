import { Eraser, Monitor, Pencil, Smartphone } from 'lucide-react-native'
import type { ActionSheetAction } from '../../../components/sheets/ActionSheetModal'
import type { Translate } from '../../../i18n/mobile-i18n'
import type { MobileNativeChatTab } from '../../../session/native-chat/conversation/mobile-native-chat-eligibility'
import { getMobileNativeChatToggleActions } from '../../../session/native-chat/conversation/mobile-native-chat-toggle-action'

type TerminalTab = MobileNativeChatTab & { id: string; terminal: string | null }

export function getMobileTerminalActionSheetActions<
  Target extends { handle: string },
  Tab extends TerminalTab
>(args: {
  target: Target | null
  tabs: readonly Tab[]
  isTabChatView: (tabId: string) => boolean
  hostCapabilities?: readonly string[] | null
  nativeChatTranscriptIsLocalReadable: boolean
  onToggleChat: (tabId: string) => void
  /** Continue in chat, for a terminal whose conversation a chat can take over. */
  chatContinuationActions: ActionSheetAction[]
  isPhoneMode: (handle: string) => boolean
  onToggleDisplayMode: (handle: string) => void
  onRename: (target: Target) => void
  onClear: (target: Target) => void
  t: Translate
}): ActionSheetAction[] {
  const { target, t } = args
  if (!target) {
    return []
  }
  const phoneMode = args.isPhoneMode(target.handle)
  return [
    ...getMobileNativeChatToggleActions({
      terminalHandle: target.handle,
      hostCapabilities: args.hostCapabilities,
      tabs: args.tabs,
      isTabChatView: args.isTabChatView,
      nativeChatTranscriptIsLocalReadable: args.nativeChatTranscriptIsLocalReadable,
      onToggle: args.onToggleChat,
      t
    }),
    ...args.chatContinuationActions,
    {
      id: 'toggleDisplayMode',
      label: phoneMode
        ? t('session.terminalActionSheetActions.switchToDesktop', 'Switch to desktop')
        : t('session.terminalActionSheetActions.switchToPhone', 'Switch to phone'),
      icon: phoneMode ? Monitor : Smartphone,
      onPress: () => {
        args.onToggleDisplayMode(target.handle)
      }
    },
    {
      id: 'rename',
      label: t('session.terminalActionSheetActions.rename', 'Rename'),
      icon: Pencil,
      closeBeforePress: true,
      onPress: () => {
        args.onRename(target)
      }
    },
    {
      id: 'clearTerminal',
      label: t('session.terminalActionSheetActions.clearTerminal', 'Clear terminal'),
      icon: Eraser,
      onPress: () => {
        args.onClear(target)
      }
    }
  ]
}
