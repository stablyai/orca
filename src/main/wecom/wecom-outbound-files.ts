// Outbound file/image delivery for WeCom: uploadMedia then aibot_send_msg media message.
import { readFile } from 'node:fs/promises'
import type {
  OutboundFileItem,
  OutboundFileRefusalReason,
  OutboundFileSendResult
} from '../local-connectors/outbound-files'
import { errorMessage } from '#shared/errors/error-message'
import { parseWeComConversationExternalId } from '#shared/connectors/wecom-addressing'
import { WeComApiError, type WeComTransport } from './wecom-transport'

export function wecomFileFailure(
  reason: OutboundFileRefusalReason | undefined,
  sent: number,
  detail?: string,
  captionPosted = false
): { ok: false; refusal: string; message: string } {
  const entries: Record<string, readonly [string, string, string]> = {
    unreadable: ['invalid_args', 'WeCom could not read that file. Nothing sent.', '无法读取文件'],
    too_large: ['invalid_args', 'That file is too large for WeCom. Nothing sent.', '文件过大'],
    unreachable: [
      'not_connected',
      'WeCom is not reachable right now. Nothing sent.',
      'WeCom 当前不可达'
    ],
    rejected: [
      'refused',
      'WeCom refused the file upload or send. Nothing sent.',
      'WeCom 拒绝了文件上传或发送'
    ]
  }
  const entry = reason ? entries[reason] : undefined
  const [refusal, base, reasonText] =
    entry && sent === 0 && reason !== 'unknown_outcome'
      ? entry
      : [
          'post_uncertain',
          'WeCom may have sent part of the file. Check the chat before trying again.',
          '部分文件的发送结果不确定，请在聊天中确认'
        ]
  const message = captionPosted
    ? `文字说明已发出，但文件未能发送（${reasonText}${detail ? `：${detail}` : ''}）`
    : base
  return { ok: false, refusal, message }
}

export async function sendWeComFiles(
  getTransport: (botWid: string) => WeComTransport | null,
  externalId: string,
  files: readonly OutboundFileItem[],
  drainReplies?: (botWid: string) => Promise<boolean | void>
): Promise<OutboundFileSendResult> {
  const target = parseWeComConversationExternalId(externalId)
  if (!target) {
    return { sent: 0, failed: 'unreachable' }
  }
  const drained = await drainReplies?.(target.botWid)
  const captionPosted = drained !== false
  const failResult = (
    failed: NonNullable<OutboundFileSendResult['failed']>,
    sent: number,
    failedDetail: string
  ): OutboundFileSendResult => ({
    sent,
    failed,
    failedDetail,
    ...(drained === undefined ? {} : { textPosted: captionPosted })
  })
  const transport = getTransport(target.botWid)
  if (!transport) {
    return failResult('unreachable', 0, 'wecom_not_connected')
  }
  let sent = 0
  for (const file of files) {
    let bytes: Buffer
    try {
      bytes = await readFile(file.path)
    } catch {
      return failResult('unreadable', sent, file.name)
    }
    let sendAttempted = false
    try {
      const mediaId = await transport.uploadMedia(bytes, file.isImage ? 'image' : 'file', file.name)
      sendAttempted = true
      await transport.sendMsg(target.chatId, target.kind === 'dm' ? 1 : 2, {
        msgtype: file.isImage ? 'image' : 'file',
        ...(file.isImage ? { image: { media_id: mediaId } } : { file: { media_id: mediaId } })
      })
      sent += 1
    } catch (error) {
      const code = error instanceof WeComApiError ? error.errcode : undefined
      const msg = errorMessage(error)
      // Once sendMsg has started, a transport drop (no API errcode) may still have delivered the file.
      if (sendAttempted && (code === undefined || code < 40000)) {
        return failResult('unknown_outcome', sent, msg)
      }
      if (
        code !== undefined &&
        (code === 40001 || code === 40014 || code === 85001 || code === 48002)
      ) {
        return failResult('permission', sent, msg)
      }
      if (code !== undefined && code >= 40000 && code < 50000) {
        return failResult('rejected', sent, msg)
      }
      if (!(error instanceof WeComApiError)) {
        const networkFailure =
          sent === 0 &&
          /socket|network|ECONN|ENOTFOUND|ETIMEDOUT|timed out|closed|fetch failed/i.test(msg)
        return failResult(
          sent > 0 ? 'unknown_outcome' : networkFailure ? 'unreachable' : 'rejected',
          sent,
          msg
        )
      }
      return failResult(
        sent > 0 || code === undefined ? 'unknown_outcome' : 'unreachable',
        sent,
        msg
      )
    }
  }
  return { sent }
}
