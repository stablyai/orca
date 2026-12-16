// Feishu/Lark outbound file delivery: drains queued words, uploads via openAsBlob, and sends image or file messages.
import { createHash } from 'node:crypto'
import { openAsBlob } from 'node:fs'
import { extname } from 'node:path'
import type {
  OutboundFileItem,
  OutboundFileRefusalReason,
  OutboundFileSendResult
} from '../local-connectors/chat-adapter'
import { deliverLarkMessage, resolveLarkDeliveryTarget } from './lark-bridge-delivery'
import {
  isLarkAuthError,
  isLarkPermissionPendingError,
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
  if (err instanceof LarkApiError && !isLarkTransientError(err)) {
    const big =
      err.httpStatus === 413 || /size|exceed|too large|30\s*mb|10\s*mb/i.test(err.apiMessage)
    return phase === 'upload' && big ? 'too_large' : 'rejected'
  }
  return phase === 'send' ? 'unknown_outcome' : 'unreachable'
}

async function trySend(
  upload: () => Promise<string>,
  send: (key: string) => Promise<unknown>,
  index: number,
  canFallback: boolean
): Promise<OutboundFileSendResult | null> {
  let key = ''
  try {
    key = await upload()
  } catch (err: unknown) {
    const reason = classify(err, 'upload')
    return canFallback && (reason === 'rejected' || reason === 'too_large')
      ? null
      : { ok: false, index, reason }
  }
  if (!key) {
    return canFallback ? null : { ok: false, index, reason: 'rejected' }
  }
  try {
    await send(key)
    return { ok: true, index }
  } catch (err: unknown) {
    const reason = classify(err, 'send')
    return canFallback && reason === 'rejected' ? null : { ok: false, index, reason }
  }
}

export async function sendLarkFiles(
  deps: {
    stateStore: LarkStateStore
    getClient: (id: string) => LarkRestClient | null
    getBotNameForApp: (id: string) => string
  },
  replyInThreadDisabled: Set<string>,
  drainReplies: (appId: string) => Promise<void>,
  externalId: string,
  replyId: string,
  files: readonly OutboundFileItem[]
): Promise<OutboundFileSendResult[]> {
  const parsed = parseLarkConversationExternalId(externalId)
  const client = parsed ? deps.getClient(parsed.appId) : null
  const target = parsed
    ? resolveLarkDeliveryTarget(deps.stateStore, deps.getBotNameForApp, parsed.appId, externalId)
    : null
  if (!parsed || !client || !target) {
    return [{ ok: false, index: files[0]?.index ?? 0, reason: 'unreachable' }]
  }
  await drainReplies(parsed.appId)
  const prefix = createHash('sha256').update(replyId).digest('hex').slice(0, 32)
  const results: OutboundFileSendResult[] = []
  for (const file of files) {
    const deliver = (msgType: 'image' | 'file', content: Record<string, unknown>, tag: string) =>
      deliverLarkMessage(client, target, msgType, content, {
        replyInThreadDisabled,
        uuid: `${prefix}:${tag}${file.index}`
      })
    const imgRes = file.isImage
      ? await trySend(
          async () =>
            (await client.uploadImage({ fileName: file.name, bytes: await openAsBlob(file.path) }))
              .imageKey,
          (image_key) => deliver('image', { image_key }, 'f'),
          file.index,
          true
        )
      : null
    const fileType = FILE_TYPES[extname(file.name).toLowerCase()] ?? 'stream'
    const res = imgRes ??
      (await trySend(
        async () =>
          (
            await client.uploadFile({
              fileName: file.name,
              fileType,
              bytes: await openAsBlob(file.path)
            })
          ).fileKey,
        (file_key) => deliver('file', { file_key }, file.isImage ? 'd' : 'f'),
        file.index,
        false
      )) ?? { ok: false as const, index: file.index, reason: 'rejected' as const }
    results.push(res)
    if (!res.ok) {
      break
    }
  }
  return results
}
