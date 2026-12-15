import { openBotSettings, type BotSettingsPlace } from '@/components/bots/bot-settings-open'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { useNativeChatVisualOwner } from './media/visuals/native-chat-visual-owner'

/** Notices only carry a bot id. A structured chat also knows which computer emitted it. */
export function useOpenChatBotSettings(): (botId: string, place?: BotSettingsPlace) => void {
  const target = useNativeChatVisualOwner()?.target
  return (id, place) =>
    openBotSettings(target ? { id, hostId: getRuntimeTargetHostId(target) } : id, place)
}
