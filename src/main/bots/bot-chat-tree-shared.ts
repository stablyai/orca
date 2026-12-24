import type { BotChatTreeParams } from '../../shared/rpc-contract/bots-params'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  readBotChatTreeParts,
  runtimeBotChatTreeHost,
  type BotChatTreeParts
} from './bot-chat-tree-host'
import type { WorkspaceChatPlacementSelection } from './bot-workspace-chat-placement'
import { createSharedBotBuilds } from './shared-bot-builds'

export type { BotChatTreeParts } from './bot-chat-tree-host'

const sharedTreeBuilds = createSharedBotBuilds<BotChatTreeParts>()

/** Full reads share a build; placement and page reads have caller-specific filtering. */
export function readSharedBotChatTreeParts(
  runtime: OrcaRuntimeService,
  params: BotChatTreeParams,
  placement?: WorkspaceChatPlacementSelection
): Promise<BotChatTreeParts> {
  const host = runtimeBotChatTreeHost(runtime)
  const build = () => readBotChatTreeParts(host, params, placement)
  return placement || params.chatId !== undefined
    ? build()
    : sharedTreeBuilds(runtime, params.botId, build)
}
