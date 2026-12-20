// Attach handler for Feishu / Lark local chat actions (destination & size check before upload).
import { openAsBlob } from 'node:fs'
import { open, stat } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import type {
  ConnectorActionArgs,
  ConnectorActionResponse
} from '../../shared/connector-action-contract'
import {
  detectImageFileSignature,
  IMAGE_SIGNATURE_BYTES
} from '../../shared/file-content/image-file-signature'
import { LOCAL_CONNECTOR_CAPABILITIES } from '../local-connectors/capabilities'
import type { LocalActionContext } from '../local-connectors/chat-actions'
import { buildAnswerCard } from './lark-cards'
import { LarkApiError } from './lark-http-transport'
import type { LarkMessageResult } from './lark-rest-client'
import { resolveBotLarkClient, type LarkActionHost } from './lark-action-context'
import { larkActionUuid, mapLarkActionError, type ParsedLarkRef } from './lark-action-refs'
import { checkNotLarkWaking, larkPostedRef, sendLarkToDestination } from './lark-action-writes'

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
const MB = 1024 * 1024

async function sniffImage(filePath: string): Promise<boolean> {
  const fh = await open(filePath, 'r')
  try {
    const head = Buffer.alloc(IMAGE_SIGNATURE_BYTES)
    const { bytesRead } = await fh.read(head, 0, IMAGE_SIGNATURE_BYTES, 0)
    return detectImageFileSignature(head.subarray(0, bytesRead)) !== null
  } finally {
    await fh.close()
  }
}

export async function handleLarkAttach(
  host: LarkActionHost,
  dest: ParsedLarkRef,
  label: string,
  args: ConnectorActionArgs,
  context: LocalActionContext
): Promise<ConnectorActionResponse> {
  const resolved = resolveBotLarkClient(host, context.bot, dest.appId)
  if ('error' in resolved) {
    return { ok: false, refusal: 'not_connected', message: resolved.error }
  }
  const { client } = resolved
  const wakingRefusal = await checkNotLarkWaking(host, client, dest, context)
  if (wakingRefusal) {
    return wakingRefusal
  }
  if (!args.filePath) {
    return {
      ok: false,
      refusal: 'invalid_args',
      message: 'Pass --file <path> to attach. Nothing sent.'
    }
  }
  const limits = LOCAL_CONNECTOR_CAPABILITIES.lark.fileOut!
  const fileName = args.upload?.name ?? basename(args.filePath)
  const info = await stat(args.filePath).catch(() => null)
  if (!info || !info.isFile()) {
    return {
      ok: false,
      refusal: 'invalid_args',
      message: `Can't send ${fileName}: file not found. Nothing sent.`
    }
  }
  if (info.size === 0) {
    return {
      ok: false,
      refusal: 'invalid_args',
      message: `Can't send ${fileName}: the file is empty. Nothing sent.`
    }
  }
  if (info.size > limits.maxBytes) {
    return {
      ok: false,
      refusal: 'too_large',
      message: `Can't send ${fileName}: too large (${(info.size / MB).toFixed(1)} MB); Feishu / Lark accepts files up to ${limits.maxBytes / MB} MB. Nothing sent.`
    }
  }
  let commentPosted = false
  try {
    const comment = args.text?.trim()
    if (comment) {
      const note = await sendLarkToDestination(
        host,
        client,
        dest,
        'interactive',
        buildAnswerCard({ markdown: comment }),
        larkActionUuid(args.postId, 't')
      )
      if ('ok' in note) {
        return note
      }
      commentPosted = true
    }
    const asImage = info.size <= limits.maxImageBytes && (await sniffImage(args.filePath))
    const sendFile = async (imageMode: boolean) => {
      const bytes = await openAsBlob(args.filePath!)
      if (imageMode) {
        const up = await client.uploadImage({ fileName, bytes })
        if (!up.imageKey) {
          throw new Error('empty_image_key')
        }
        return sendLarkToDestination(
          host,
          client,
          dest,
          'image',
          { image_key: up.imageKey },
          larkActionUuid(args.postId, 'i')
        )
      }
      const fileType = FILE_TYPES[extname(fileName).toLowerCase()] ?? 'stream'
      const up = await client.uploadFile({ fileName, fileType, bytes })
      if (!up.fileKey) {
        throw new Error('empty_file_key')
      }
      return sendLarkToDestination(
        host,
        client,
        dest,
        'file',
        { file_key: up.fileKey },
        larkActionUuid(args.postId, 'f')
      )
    }
    let sent: LarkMessageResult | Extract<ConnectorActionResponse, { ok: false }>
    try {
      sent = await sendFile(asImage)
    } catch (err) {
      if (!asImage || !(err instanceof LarkApiError)) {
        throw err
      }
      sent = await sendFile(false)
    }
    if ('ok' in sent) {
      return sent
    }
    return { ok: true, result: { target: { ref: larkPostedRef(dest, sent), label } } }
  } catch (error) {
    const mapped = mapLarkActionError(error, { verb: 'attach', label, isWrite: true })
    return commentPosted
      ? {
          ...mapped,
          message: `${mapped.message} The comment text was already posted; send only the file.`
        }
      : mapped
  }
}
