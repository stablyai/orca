import type { MobileSessionGroups } from '../../mobile-session-groups'
import { SquareTerminal } from 'lucide-react-native'
import type { ActionSheetAction } from '../../../components/sheets/ActionSheetModal'
import type { Translate } from '../../../i18n/mobile-i18n'
import { agentForksConversations } from '../../../../../src/shared/agent-launch/startup/agent-resume-argv'
import { SESSION_TABS_CHAT_FORK_CLI_RUNTIME_CAPABILITY } from '../../../../../src/shared/remote-runtime/protocol/session-tabs-runtime-capabilities'

export function canOfferMobileNativeChatCliFork(args: {
  agent: string
  hostCapabilities: readonly string[] | undefined
  workspaceOnPairedHost: boolean
}): boolean {
  return (
    args.workspaceOnPairedHost &&
    agentForksConversations(args.agent) &&
    args.hostCapabilities?.includes(SESSION_TABS_CHAT_FORK_CLI_RUNTIME_CAPABILITY) === true
  )
}

export function getMobileNativeChatCliForkActions(args: {
  controller: Pick<MobileSessionGroups, 'connection' | 'terminalCreate'>
  tab: { sessionId: string; agent: string } | null
  workspaceOnPairedHost: boolean
  t: Translate
}): ActionSheetAction[] {
  const { client, hostCapabilities } = args.controller.connection
  const { handleCreateTerminal } = args.controller.terminalCreate
  const { tab } = args
  if (
    !client ||
    !tab ||
    !canOfferMobileNativeChatCliFork({
      agent: tab.agent,
      hostCapabilities,
      workspaceOnPairedHost: args.workspaceOnPairedHost
    })
  ) {
    return []
  }
  return [
    {
      id: 'continueInTerminal',
      // The desktop's label for the same copy: the chat keeps its own session.
      label: args.t('session.nativeChatCliFork.continueInTerminal', 'Open a copy in terminal'),
      icon: SquareTerminal,
      onPress: () => {
        void handleCreateTerminal(undefined, {
          sourceChatFork: { sessionId: tab.sessionId, agent: tab.agent }
        })
      }
    }
  ]
}
