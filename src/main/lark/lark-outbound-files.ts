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
import { larkTurnRequest } from './lark-own-answers'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkStateStore } from './lark-state-store'

// .mp4/.opus stay unmapped (-> stream): their keys are media/audio resources
// that Feishu rejects when sent as msg_type "file".
const FILE_TYPES: Readonly<Record<string, 'pdf' | 'doc' | 'xls' | 'ppt'>> = {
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

class StaleLarkClientError extends Error {}

function classify(err: unknown, phase: 'upload' | 'send'): OutboundFileRefusalReason {
  if (isLarkPermissionPendingError(err) || isLarkAuthError(err)) {
    return 'permission'
  }
  if (err instanceof StaleLarkClientError || isLarkQuotaExceededError(err)) {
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
  asImage: boolean,
  assertCurrent?: () => void
): Promise<string> {
  const bytes = await openAsBlob(file.path)
  assertCurrent?.()
  if (asImage) {
    return (await client.uploadImage({ fileName: file.name, bytes, assertCurrent })).imageKey
  }
  const fileType = FILE_TYPES[extname(file.name).toLowerCase()] ?? 'stream'
  return (await client.uploadFile({ fileName: file.name, fileType, bytes, assertCurrent })).fileKey
}

export async function sendLarkFiles(input: {
  stateStore: LarkStateStore
  getClient: (id: string) => LarkRestClient | null
  getBotNameForApp: (id: string) => string
  replyInThreadDisabled: Set<string>
  drainReplies: (appId: string) => Promise<void>
  externalId: string
  replyId: string
  files: readonly OutboundFileItem[]
}): Promise<OutboundFileSendResult> {
  const { externalId, replyId, files, replyInThreadDisabled } = input
  const parsed = parseLarkConversationExternalId(externalId)
  const client = parsed ? input.getClient(parsed.appId) : null
  const target = parsed
    ? resolveLarkDeliveryTarget(
        input.stateStore,
        input.getBotNameForApp,
        parsed.appId,
        externalId,
        larkTurnRequest(externalId)
      )
    : null
  if (!parsed || !client || !target) {
    return { sent: 0, failed: 'unreachable' }
  }
  const assertCurrent = () => {
    if (input.getClient(parsed.appId) !== client) {
      throw new StaleLarkClientError('Lark client disconnected or replaced')
    }
  }
  await input.drainReplies(parsed.appId)
  const prefix = createHash('sha256').update(replyId).digest('hex').slice(0, 32)
  for (const [index, file] of files.entries()) {
    const sendAs = async (asImage: boolean): Promise<OutboundFileRefusalReason | null> => {
      let phase: 'upload' | 'send' = 'upload'
      try {
        assertCurrent()
        const key = await uploadLarkFileKey(client, file, asImage, assertCurrent)
        assertCurrent()
        if (!key) {
          return 'rejected'
        }
        phase = 'send'
        const tag = asImage || !file.isImage ? 'f' : 'd'
        const body = asImage ? { image_key: key } : { file_key: key }
        await deliverLarkMessage(client, target, asImage ? 'image' : 'file', body, {
          assertCurrent,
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
