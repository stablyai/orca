import type { BotChatTreeParams } from '../../shared/rpc-contract/bots-params'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  readBotChatTreeParts,
  runtimeBotChatTreeHost,
  type BotChatTreeParts
} from './bot-chat-tree-host'
import type { WorkspaceChatPlacementSelection } from './bot-workspace-chat-placement'
import { createSharedBotBuilds } from './shared-bot-builds'

const sharedTreeBuilds = createSharedBotBuilds<BotChatTreeParts>()

/** A full read is shared by every caller asking at once; a page read is one caller's own. */
export function readSharedBotChatTreeParts(
  runtime: OrcaRuntimeService,
  params: BotChatTreeParams,
  placement?: WorkspaceChatPlacementSelection
): Promise<BotChatTreeParts> {
  const host = runtimeBotChatTreeHost(runtime)
  if (placement) {
    // Different placement sets cannot share the empty-chat filtering in a base build.
    return readBotChatTreeParts(host, params, placement)
  }
  return params.chatId === undefined
    ? sharedTreeBuilds(runtime, params.botId, () => readBotChatTreeParts(host, params))
    : readBotChatTreeParts(host, params)
}
