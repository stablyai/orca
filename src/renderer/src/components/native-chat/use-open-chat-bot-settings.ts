import { useContext } from 'react'
import { openBotSettings, type BotSettingsPlace } from '@/components/bots/bot-settings-open'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { NativeChatMarkdownImageOwnerContext } from './media/images/native-chat-markdown-image-owner'
import { useNativeChatVisualOwner } from './media/visuals/native-chat-visual-owner'

/** Notices only carry a bot id. A structured chat also knows which computer emitted it. */
export function useOpenChatBotSettings(): (botId: string, place?: BotSettingsPlace) => void {
  const owner = useNativeChatVisualOwner()
  const image = useContext(NativeChatMarkdownImageOwnerContext)
  const target = owner?.target ?? image?.runtimeContext?.target
  return (id, place) =>
    openBotSettings(target ? { id, hostId: getRuntimeTargetHostId(target) } : id, place)
}
