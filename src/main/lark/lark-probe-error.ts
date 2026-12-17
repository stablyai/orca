import type { LarkAccessProbeResult, LarkBotInfo } from './lark-rest-client'
import {
  isLarkAuthError,
  isLarkPermissionPendingError,
  LarkApiError,
  type LarkRawRecord
} from './lark-http-transport'
import { checkLarkSendAsBotPermission } from './lark-send-permission'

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
  authedGet?: (path: string) => Promise<LarkRawRecord>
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
  if (client.authedGet) {
    try {
      canSendReplies = await checkLarkSendAsBotPermission({
        authedGet: client.authedGet.bind(client)
      })
    } catch (error) {
      const failed = classifyProbeError(error, id)
      if (failed) {
        return failed
      }
    }
  }
  const sendPerm = canSendReplies !== undefined ? { canSendReplies } : {}
  try {
    const chat = (await client.listChats({ pageSize: 1 })).items[0]
    if (!chat) {
      // No chat to read from: group messages are untested, not working.
      return {
        status: 'connected',
        ...id,
        groupMsgStatus: 'unknown',
        appEnabled: true,
        ...sendPerm
      }
    }
    await client.listMessages({ containerId: chat.chatId, pageSize: 1 })
    return { status: 'connected', ...id, groupMsgStatus: 'active', appEnabled: true, ...sendPerm }
  } catch (error) {
    const classified = classifyProbeError(error, id)
    if (classified?.status === 'pending_admin') {
      return { ...classified, appEnabled: true, ...sendPerm }
    }
    return (
      classified ?? {
        status: 'connected',
        ...id,
        groupMsgStatus: 'unknown',
        appEnabled: true,
        ...sendPerm
      }
    )
  }
}
