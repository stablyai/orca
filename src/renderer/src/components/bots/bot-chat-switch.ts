// A bot's Home Chat sets the bot's default agent, so switching its agent there asks first. Its other
// chats switch on their own and mark their divider "This chat only".
import { createContext, useMemo } from 'react'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  useNativeChatHarnessSwitch,
  type NativeChatHarnessSwitchControl
} from '../native-chat/session/options/structured/use-native-chat-harness-switch'
import { useConfirmBotHomeAgentSwitch } from './bot-home-agent-switch-confirm'
import { useBotForWorkspace } from './bot-workspace'

/** Set in a bot's chat other than its Home Chat, where a switch leaves the bot's default alone. */
export type BotChatSwitchScope = { botName: string; defaultAgent: string }

export const BotChatSwitchScopeContext = createContext<BotChatSwitchScope | null>(null)

/** The chat's harness switch: it asks first in the bot's Home Chat and passes scope for its other chats. */
export function useBotChatHarnessSwitch(
  ownerWorktreeId: string | null | undefined,
  args: Parameters<typeof useNativeChatHarnessSwitch>[0]
): {
  harnessSwitch: NativeChatHarnessSwitchControl | null
  switchScope: BotChatSwitchScope | null
} {
  const control = useNativeChatHarnessSwitch(args)
  const { sessionId } = args
  // The chat's own host: another host's bot can share its home id.
  const bot = useBotForWorkspace(ownerWorktreeId ?? null, getRuntimeTargetHostId(args.target))
  const confirmHomeSwitch = useConfirmBotHomeAgentSwitch()
  // A teammate's chats never change the bot's default, so they neither ask nor note it.
  // Only the bot's own workspace: a view of a teammate's workspace holds their chats.
  const ownersBot =
    bot !== null &&
    !bot.shareViewer &&
    ownerWorktreeId === folderWorkspaceKey(bot.folderWorkspaceId)
  const place = !ownersBot ? null : bot.chatSessionId === sessionId ? 'home' : 'other'
  const botName = bot?.name
  const defaultAgent = bot?.agent
  const switchScope = useMemo(
    () =>
      place === 'other' && botName !== undefined && defaultAgent !== undefined
        ? { botName, defaultAgent }
        : null,
    [place, botName, defaultAgent]
  )
  const pinnedPermissionMode = bot?.permissionMode
  const harnessSwitch = useMemo(() => {
    const configuredControl =
      control && pinnedPermissionMode ? { ...control, pinnedPermissionMode } : control
    if (!configuredControl || configuredControl.unavailable || place !== 'home' || !botName) {
      return configuredControl
    }
    const { switchTo, activeAgent, selectedAgent } = configuredControl
    return {
      ...configuredControl,
      switchTo: async (
        agent: string,
        options?: Readonly<Record<string, string>>,
        modelLabel?: string
      ): Promise<boolean> => {
        // A model or effort change within the chosen agent, or going back, applies quietly.
        if (agent === activeAgent || agent === selectedAgent) {
          return switchTo(agent, options, modelLabel)
        }
        return (await confirmHomeSwitch(botName, agent))
          ? switchTo(agent, options, modelLabel)
          : false
      }
    }
  }, [control, place, botName, confirmHomeSwitch, pinnedPermissionMode])
  return { harnessSwitch, switchScope }
}
