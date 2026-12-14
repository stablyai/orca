// A bot's Home Chat sets the bot's default agent, so switching its agent there asks first. Its other
// chats switch on their own and say the default stayed.
import { createContext, useMemo } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { openBotHomeTab, readBots } from '@/lib/bot-catalog'
import type { Bot } from '../../../../shared/bot-types'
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

/** Says a chat-only switch left the bot's default alone, with a way to its Home Chat. */
export function showChatOnlySwitchToast(
  bot: { botId: string; hostId: Bot['hostId']; botName: string; defaultAgent: string },
  agent: string
): void {
  toast(
    translate(
      'bots.chatAgentSwitch.toast',
      'Switched this chat to {{agent}} — {{name}}’s default is still {{defaultAgent}}.',
      {
        agent: structuredAgentLabel(agent),
        name: bot.botName,
        defaultAgent: structuredAgentLabel(bot.defaultAgent)
      }
    ),
    {
      // A later switch replaces it rather than stacking.
      id: `bot-chat-only-switch:${bot.botId}`,
      action: {
        label: translate('bots.chatAgentSwitch.openHome', 'Open Home Chat'),
        onClick: () => {
          const listed = readBots().find(
            (entry) => entry.id === bot.botId && entry.hostId === bot.hostId
          )
          if (listed) {
            void openBotHomeTab(listed)
          }
        }
      }
    }
  )
}

/** The chat's harness switch: it asks first in the bot's Home Chat and notes it in the bot's other chats. */
export function useBotChatHarnessSwitch(
  ownerWorktreeId: string | null | undefined,
  args: Parameters<typeof useNativeChatHarnessSwitch>[0]
): {
  harnessSwitch: NativeChatHarnessSwitchControl | null
  switchScope: BotChatSwitchScope | null
} {
  const control = useNativeChatHarnessSwitch(args)
  const { sessionId } = args
  const remote = args.target.kind !== 'local'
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
  const botId = bot?.id
  const hostId = bot?.hostId
  const botName = bot?.name
  const defaultAgent = bot?.agent
  const switchScope = useMemo(
    () =>
      place === 'other' && botName !== undefined && defaultAgent !== undefined
        ? { botName, defaultAgent }
        : null,
    [place, botName, defaultAgent]
  )
  const harnessSwitch = useMemo(() => {
    if (!control || control.unavailable || !place || !botName || !defaultAgent) {
      return control
    }
    const { switchTo, activeAgent, selectedAgent } = control
    return {
      ...control,
      switchTo: async (
        agent: string,
        options?: Readonly<Record<string, string>>,
        modelLabel?: string
      ): Promise<boolean> => {
        // A model or effort change within the chosen agent, or going back, applies quietly.
        if (agent === activeAgent || agent === selectedAgent) {
          return switchTo(agent, options, modelLabel)
        }
        if (place === 'home') {
          return (await confirmHomeSwitch(botName, agent, modelLabel, remote))
            ? switchTo(agent, options, modelLabel)
            : false
        }
        const saved = await switchTo(agent, options, modelLabel)
        // Back on the bot's default, there is nothing to point out.
        if (saved && botId && hostId && agent !== defaultAgent) {
          showChatOnlySwitchToast({ botId, hostId, botName, defaultAgent }, agent)
        }
        return saved
      }
    }
  }, [control, place, botId, hostId, botName, defaultAgent, remote, confirmHomeSwitch])
  return { harnessSwitch, switchScope }
}
