// One access probe: is the app usable, and can it read group messages in the chosen mode?
import {
  larkGroupMode,
  type LarkGroupMode,
  type LarkGroupMsgStatus
} from '../../shared/connector-bot-lark-contract'
import { classifyProbeError } from './lark-probe-error'

export type LarkAccessProbeResult = {
  status: 'connected' | 'pending_admin' | 'auth_error'
  botOpenId?: string
  botName?: string
  groupMsgStatus: LarkGroupMsgStatus
  /** The app version itself is not published/enabled yet, in any mode. */
  activationPending?: boolean
  errorCode?: number | null
}

/** The slice of LarkRestClient a probe needs. */
export type LarkProbeTarget = {
  getBotInfo(): Promise<{ openId: string; appName: string; activateStatus: number }>
  listChats(options: { pageSize?: number }): Promise<{ items: { chatId: string }[] }>
  listMessages(options: { containerId: string; pageSize?: number }): Promise<unknown>
}

/**
 * `mention_only` never touches the group-read APIs, so its result cannot report a missing or
 * pending scope: no `im:message.group_msg` was ever asked for.
 */
export async function probeLarkAccess(
  target: LarkProbeTarget,
  options: { groupMode?: LarkGroupMode } = {}
): Promise<LarkAccessProbeResult> {
  const mentionOnly = larkGroupMode(options.groupMode) === 'mention_only'
  let info: { openId: string; appName: string; activateStatus: number }
  try {
    info = await target.getBotInfo()
  } catch (error) {
    const failed = classifyProbeError(error, {})
    if (!failed) {
      throw error
    }
    // In mention-only a refused probe is never the group scope: the app itself is not enabled.
    return mentionOnly && failed.status === 'pending_admin'
      ? { ...failed, groupMsgStatus: 'not_requested', activationPending: true }
      : failed
  }
  const id = { botOpenId: info.openId || undefined, botName: info.appName || undefined }
  if (info.activateStatus !== 2) {
    return {
      status: 'pending_admin',
      ...id,
      groupMsgStatus: mentionOnly ? 'not_requested' : 'pending_admin',
      activationPending: true
    }
  }
  if (mentionOnly) {
    return { status: 'connected', ...id, groupMsgStatus: 'not_requested' }
  }
  try {
    const chat = (await target.listChats({ pageSize: 1 })).items[0]
    if (!chat) {
      // No chat to read from: group messages are untested, not working.
      return { status: 'connected', ...id, groupMsgStatus: 'unknown' }
    }
    await target.listMessages({ containerId: chat.chatId, pageSize: 1 })
    return { status: 'connected', ...id, groupMsgStatus: 'active' }
  } catch (error) {
    return (
      classifyProbeError(error, id) ?? { status: 'connected', ...id, groupMsgStatus: 'unknown' }
    )
  }
}

/** The credential patch a probe implies; `activationPending: false` clears a stale flag. */
export function larkProbeMetadata(probe: LarkAccessProbeResult): {
  groupMsgStatus: LarkGroupMsgStatus
  activationPending: boolean
  botOpenId?: string
  botName?: string
} {
  return {
    groupMsgStatus: probe.groupMsgStatus,
    activationPending: probe.activationPending ?? false,
    ...(probe.botOpenId ? { botOpenId: probe.botOpenId } : {}),
    ...(probe.botName ? { botName: probe.botName } : {})
  }
}
