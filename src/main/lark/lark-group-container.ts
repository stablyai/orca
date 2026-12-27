// Routes group container openings through reply-mode tracking while keeping DM openings on upstream logic.
import { openLarkGroupThread } from './lark-bridge-delivery'
import {
  openOrReuseLarkContainerCore,
  type LarkGroupReplyModeResolver
} from './lark-group-reply-mode'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkRoutedMessage } from './lark-router-types'
import type { LarkStateStore } from './lark-state-store'
import { openOrReuseLarkContainer } from './lark-topic-turn'

export async function openOrReuseLarkGroupContainer(params: {
  client: LarkRestClient
  routed: LarkRoutedMessage
  stateStore: LarkStateStore
  replyInThreadDisabled: Set<string>
  resolveGroupReplyMode?: LarkGroupReplyModeResolver
  now: number
}) {
  if (!params.routed.isGroup) {
    return { ...(await openOrReuseLarkContainer(params)), replyMode: undefined }
  }
  return openOrReuseLarkContainerCore(params, openLarkGroupThread)
}
