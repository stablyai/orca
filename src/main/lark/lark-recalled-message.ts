// Feishu/Lark redelivers an unacknowledged event for hours, even after its message was recalled.
import { LarkApiError } from './lark-http-transport'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkInboundMessageEvent } from './lark-ws-events'

const LATE_EVENT_MS = 60_000
const LOOKUP_TIMEOUT_MS = 5_000
// 230011 recalled; 230110 deleted: https://open.feishu.cn/document/server-docs/im-v1/message/get
const GONE_MESSAGE_CODES = new Set([230011, 230110])

/** Asks Lark about a late event only; false unless Lark says its message is gone. */
export async function isLateLarkMessageGone(
  client: Pick<LarkRestClient, 'getMessage'> | undefined,
  { messageId, createTime }: Pick<LarkInboundMessageEvent, 'messageId' | 'createTime'>,
  now: number
): Promise<boolean> {
  if (!client || !createTime || !(now - Number(createTime) > LATE_EVENT_MS)) {
    return false
  }
  try {
    const items = await client.getMessage(messageId, {
      maxRateLimitRetries: 0,
      timeoutMs: LOOKUP_TIMEOUT_MS
    })
    return items.some((item) => item.messageId === messageId && item.deleted === true)
  } catch (error) {
    return error instanceof LarkApiError && GONE_MESSAGE_CODES.has(error.code ?? 0)
  }
}
