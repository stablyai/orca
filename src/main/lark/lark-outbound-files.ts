// Feishu/Lark outbound file delivery: drains queued words, uploads via openAsBlob, and sends image or file messages.
import { createHash } from 'node:crypto'
import { openAsBlob } from 'node:fs'
import { extname } from 'node:path'
import type {
  OutboundFileItem,
  OutboundFileRefusalReason,
  OutboundFileSendResult
} from '../local-connectors/outbound-files'
import { deliverLarkMessage, resolveLarkDeliveryTarget } from './lark-bridge-delivery'
import {
  isLarkAuthError,
  isLarkPermissionPendingError,
  isLarkQuotaExceededError,
  isLarkTransientError,
  LarkApiError
} from './lark-http-transport'
import { parseLarkConversationExternalId } from './lark-message-text'
import type { LarkRestClient } from './lark-rest-client'
import { isSingleCardApp } from './lark-single-card-scope'
import type { LarkStateStore } from './lark-state-store'

const FILE_TYPES: Readonly<Record<string, 'opus' | 'mp4' | 'pdf' | 'doc' | 'xls' | 'ppt'>> = {
  '.opus': 'opus',
  '.mp4': 'mp4',
  '.pdf': 'pdf',
  '.doc': 'doc',
  '.docx': 'doc',
  '.xls': 'xls',
  '.xlsx': 'xls',
  '.ppt': 'ppt',
  '.pptx': 'ppt'
}

/** Definite 4xx rejection (excluding 401/429 and auth/permission errors) safe for image->file fallback. */
export function isLarkDefinite4xx(err: unknown): boolean {
  return (
    err instanceof LarkApiError &&
    !isLarkTransientError(err) &&
    !isLarkAuthError(err) &&
    !isLarkPermissionPendingError(err) &&
    err.httpStatus >= 400 &&
    err.httpStatus < 500
  )
}

function classify(err: unknown, phase: 'upload' | 'send'): OutboundFileRefusalReason {
  if (isLarkPermissionPendingError(err) || isLarkAuthError(err)) {
    return 'permission'
  }
  if (isLarkQuotaExceededError(err)) {
    return 'unreachable'
  }
  if (err instanceof LarkApiError && !isLarkTransientError(err)) {
    return 'rejected'
  }
  return phase === 'send' ? 'unknown_outcome' : 'unreachable'
}

export async function uploadLarkFileKey(
  client: Pick<LarkRestClient, 'uploadImage' | 'uploadFile'>,
  file: Pick<OutboundFileItem, 'path' | 'name'>,
  asImage: boolean
): Promise<string> {
  const bytes = await openAsBlob(file.path)
  if (asImage) {
    return (await client.uploadImage({ fileName: file.name, bytes })).imageKey
  }
  const fileType = FILE_TYPES[extname(file.name).toLowerCase()] ?? 'stream'
  return (await client.uploadFile({ fileName: file.name, fileType, bytes })).fileKey
}

// 结果写入后回合仍可能继续发附件。新回合按自身绑定判断，旧卡不影响普通请求。
export function blocksLarkFiles(store: LarkStateStore, externalId: string, turnId?: number) {
  const parsed = parseLarkConversationExternalId(externalId)
  if (!parsed || !isSingleCardApp(parsed.appId)) {
    return false
  }
  const cards = store.listPendingStatusCards(parsed.appId, externalId)
  const bound =
    turnId === undefined ? undefined : cards.findLast((c) => c.singleCardTurnId === turnId)
  if (bound) {
    return true
  }
  const latest = cards.at(-1)
  return Boolean(
    latest?.singleCard &&
    !latest.singleCardTurnEnded &&
    (turnId === undefined || latest.singleCardTurnId === undefined)
  )
}

export async function sendLarkFiles(input: {
  stateStore: LarkStateStore
  getClient: (id: string) => LarkRestClient | null
  getBotNameForApp: (id: string) => string
  replyInThreadDisabled: Set<string>
  drainReplies: (appId: string) => Promise<void>
  externalId: string
  replyId: string
  turnId?: number
  files: readonly OutboundFileItem[]
}): Promise<OutboundFileSendResult> {
  const { externalId, replyId, files, replyInThreadDisabled } = input
  const parsed = parseLarkConversationExternalId(externalId)
  const client = parsed ? input.getClient(parsed.appId) : null
  const target = parsed
    ? resolveLarkDeliveryTarget(input.stateStore, input.getBotNameForApp, parsed.appId, externalId)
    : null
  if (!parsed || !client || !target) {
    return { sent: 0, failed: 'unreachable' }
  }
  // 文件会单独发消息，单卡模式在上传前拒绝。
  if (target.isGroup && blocksLarkFiles(input.stateStore, externalId, input.turnId)) {
    return { sent: 0, failed: 'rejected' }
  }
  await input.drainReplies(parsed.appId)
  const prefix = createHash('sha256').update(replyId).digest('hex').slice(0, 32)
  for (const [index, file] of files.entries()) {
    if (input.getClient(parsed.appId) !== client) {
      return { sent: index, failed: 'unreachable' }
    }
    const sendAs = async (asImage: boolean): Promise<OutboundFileRefusalReason | null> => {
      let phase: 'upload' | 'send' = 'upload'
      try {
        const key = await uploadLarkFileKey(client, file, asImage)
        if (!key) {
          return 'rejected'
        }
        phase = 'send'
        const tag = asImage || !file.isImage ? 'f' : 'd'
        const body = asImage ? { image_key: key } : { file_key: key }
        await deliverLarkMessage(client, target, asImage ? 'image' : 'file', body, {
          replyInThreadDisabled,
          uuid: `${prefix}:${tag}${index}`
        })
        return null
      } catch (err: unknown) {
        return classify(err, phase)
      }
    }
    let reason = await sendAs(file.isImage)
    if (reason === 'rejected' && file.isImage) {
      reason = await sendAs(false)
    }
    if (reason) {
      return { sent: index, failed: reason }
    }
  }
  return { sent: files.length }
}
