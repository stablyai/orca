import type { LarkGroupMsgStatus } from '../../shared/connector-bot-lark-contract'
import type { LarkBotInfo } from './lark-rest-client'
import {
  isLarkAuthError,
  isLarkPermissionPendingError,
  LarkApiError,
  type LarkRawRecord
} from './lark-http-transport'
import { checkLarkSendAsBotPermission } from './lark-send-permission'

export type LarkAccessProbeResult = {
  status: 'connected' | 'pending_admin' | 'pending_enable' | 'auth_error'
  botOpenId?: string
  botName?: string
  groupMsgStatus: LarkGroupMsgStatus
  appEnabled?: boolean
  canSendReplies?: boolean
  errorCode?: number | null
}

export function classifyProbeError(
  error: unknown,
  id: { botOpenId?: string; botName?: string }
): LarkAccessProbeResult | null {
  const errorCode = error instanceof LarkApiError ? error.code : null
  if (isLarkAuthError(error)) {
    return { status: 'auth_error', ...id, groupMsgStatus: 'unknown', errorCode }
  }
  return isLarkPermissionPendingError(error)
    ? { status: 'pending_admin', ...id, groupMsgStatus: 'pending_admin', errorCode }
    : null
}

export async function probeLarkAccess(client: {
  getBotInfo: () => Promise<LarkBotInfo>
  listChats: (options?: { pageSize?: number }) => Promise<{ items: { chatId: string }[] }>
  listMessages: (input: { containerId: string; pageSize?: number }) => Promise<unknown>
  authedGet: (path: string) => Promise<LarkRawRecord>
}): Promise<LarkAccessProbeResult> {
  let info: LarkBotInfo
  try {
    info = await client.getBotInfo()
  } catch (error) {
    const failed = classifyProbeError(error, {})
    if (failed) {
      return failed
    }
    throw error
  }
  const id = { botOpenId: info.openId || undefined, botName: info.appName || undefined }
  if (info.activateStatus !== 2) {
    return { status: 'pending_enable', ...id, groupMsgStatus: 'pending_admin', appEnabled: false }
  }
  let canSendReplies: boolean | undefined
  try {
    canSendReplies = await checkLarkSendAsBotPermission(client)
  } catch (error) {
    const failed = classifyProbeError(error, id)
    if (failed) {
      return failed
    }
  }
  let result: LarkAccessProbeResult
  try {
    const chat = (await client.listChats({ pageSize: 1 })).items[0]
    if (!chat) {
      // No chat to read from: group messages are untested, not working.
      result = { status: 'connected', ...id, groupMsgStatus: 'unknown', appEnabled: true }
    } else {
      await client.listMessages({ containerId: chat.chatId, pageSize: 1 })
      result = { status: 'connected', ...id, groupMsgStatus: 'active', appEnabled: true }
    }
  } catch (error) {
    const classified = classifyProbeError(error, id)
    result =
      classified?.status === 'pending_admin'
        ? { ...classified, appEnabled: true }
        : (classified ?? {
            status: 'connected',
            ...id,
            groupMsgStatus: 'unknown',
            appEnabled: true
          })
  }
  return result.status !== 'auth_error' && canSendReplies !== undefined
    ? { ...result, canSendReplies }
    : result
}
