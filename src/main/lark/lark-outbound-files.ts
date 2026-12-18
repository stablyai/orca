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

async function uploadKey(client: LarkRestClient, file: OutboundFileItem, asImage: boolean) {
  const bytes = await openAsBlob(file.path)
  if (asImage) {
    return (await client.uploadImage({ fileName: file.name, bytes })).imageKey
  }
  const fileType = FILE_TYPES[extname(file.name).toLowerCase()] ?? 'stream'
  return (await client.uploadFile({ fileName: file.name, fileType, bytes })).fileKey
}

export async function sendLarkFiles(input: {
  stateStore: LarkStateStore
  getClient: (id: string) => LarkRestClient | null
  getBotNameForApp: (id: string) => string
  replyInThreadDisabled: Set<string>
  drainReplies: (appId: string) => Promise<void>
  onQuotaExceeded?: (appId: string) => void
  onSendSucceeded?: (appId: string) => void
  externalId: string
  replyId: string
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
  await input.drainReplies(parsed.appId)
  const prefix = createHash('sha256').update(replyId).digest('hex').slice(0, 32)
  for (const [index, file] of files.entries()) {
    if (input.getClient(parsed.appId) !== client) {
      return { sent: index, failed: 'unreachable' }
    }
    const sendAs = async (asImage: boolean): Promise<OutboundFileRefusalReason | null> => {
      let phase: 'upload' | 'send' = 'upload'
      try {
        const key = await uploadKey(client, file, asImage)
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
        input.onSendSucceeded?.(parsed.appId)
        return null
      } catch (err: unknown) {
        if (isLarkQuotaExceededError(err)) {
          input.onQuotaExceeded?.(parsed.appId)
        }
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
