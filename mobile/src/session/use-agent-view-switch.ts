import { MessageSquare, SquareTerminal } from 'lucide-react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useIsStepping, useOpensBeside } from '../navigation/open-beside'
import type { MobileSessionGroups } from './mobile-session-groups'
import { mobileAgentViewSwitch } from './native-chat/conversation/mobile-native-chat-toggle-action'

export type AgentViewSwitchController = Pick<
  MobileSessionGroups,
  'selection' | 'tabState' | 'nativeChat' | 'terminalWebview'
> & { terminalSend: Pick<MobileSessionGroups['terminalSend'], 'dismissSoftwareKeyboard'> }

/** On an opened iPhone Duo the strip also holds Feed's steps, or the work beside a chat, so the switch waits in ⋯. */
export function useSwitchInMenu(canDockPanel: boolean): boolean {
  const stepping = useIsStepping()
  return useOpensBeside() && (stepping || canDockPanel)
}

/** A terminal agent's other view, its chat or its terminal; null for a tab that has only one. */
export function useAgentViewSwitch(controller: AgentViewSwitchController) {
  const t = useMobileTranslation()
  const { activeSessionTab } = controller.selection
  const { activeSessionTabId, activeHandle } = controller.tabState
  const { nativeChatController, nativeChatTranscriptIsLocalReadable } = controller.nativeChat
  const { sessionViewReady, showNativeChat, setTabView } = nativeChatController
  if (
    !sessionViewReady ||
    activeSessionTab?.type !== 'terminal' ||
    activeSessionTab.id !== activeSessionTabId
  ) {
    return null
  }
  const action = mobileAgentViewSwitch({
    terminalHandle: activeHandle,
    isChat: showNativeChat,
    nativeChatTranscriptIsLocalReadable,
    t,
    tab: activeSessionTab
  })
  return (
    action && {
      label: action.label,
      icon: showNativeChat ? SquareTerminal : MessageSquare,
      switchView: () => {
        controller.terminalWebview.stopTerminalScroll()
        controller.terminalSend.dismissSoftwareKeyboard()
        setTabView(activeSessionTabId, showNativeChat ? 'terminal' : 'chat')
      }
    }
  )
}
