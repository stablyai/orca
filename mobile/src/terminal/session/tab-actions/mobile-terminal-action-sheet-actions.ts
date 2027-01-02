import { Copy, Eraser, Monitor, Pencil, Smartphone } from 'lucide-react-native'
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
  nativeChatTranscriptIsLocalReadable: boolean
  onToggleChat: (tabId: string) => void
  /** Resume in new chat, for a terminal whose conversation a chat can take over. */
  chatContinuationActions: ActionSheetAction[]
  isPhoneMode: (handle: string) => boolean
  onToggleDisplayMode: (handle: string) => void
  onRename: (target: Target) => void
  onCopyTerminalId: (handle: string) => void
  onClear: (target: Target) => void
  t: Translate
}): ActionSheetAction[] {
  const { target, t } = args
  if (!target) {
    return []
  }
  const phoneMode = args.isPhoneMode(target.handle)
  const chatToggle = getMobileNativeChatToggleActions({
    terminalHandle: target.handle,
    tabs: args.tabs,
    isTabChatView: args.isTabChatView,
    nativeChatTranscriptIsLocalReadable: args.nativeChatTranscriptIsLocalReadable,
    onToggle: args.onToggleChat,
    t
  })
  const readsChat =
    chatToggle.length > 0 &&
    args.tabs.some((tab) => tab.terminal === target.handle && args.isTabChatView(tab.id))
  // The chat covers the terminal, so its width and Clear would act there on something unseen.
  const onTerminal = (action: ActionSheetAction) => (readsChat ? [] : [action])
  return [
    ...chatToggle,
    ...args.chatContinuationActions,
    ...onTerminal({
      id: 'toggleDisplayMode',
      label: phoneMode
        ? t('session.terminalActionSheetActions.useDesktopWidth', 'Use desktop width')
        : t('session.terminalActionSheetActions.fitToPhone', 'Fit to phone'),
      icon: phoneMode ? Monitor : Smartphone,
      onPress: () => {
        args.onToggleDisplayMode(target.handle)
      }
    }),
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
      id: 'copyTerminalId',
      label: t('session.terminalActionSheetActions.copyTerminalId', 'Copy Terminal ID'),
      icon: Copy,
      onPress: () => {
        args.onCopyTerminalId(target.handle)
      }
    },
    ...onTerminal({
      id: 'clearTerminal',
      label: t('session.terminalActionSheetActions.clearTerminal', 'Clear terminal'),
      icon: Eraser,
      onPress: () => {
        args.onClear(target)
      }
    })
  ]
}
