// Shared outbound file owner for local connectors: validates files, orders after queued words, and maps refusals.
import { open, stat } from 'node:fs/promises'
import {
  CONNECTOR_SOURCE_NAMES,
  type ConnectorSource
} from '../../shared/connectors/external-conversation-link'
import {
  detectImageFileSignature,
  IMAGE_SIGNATURE_BYTES,
  type ImageFileSignature
} from '../../shared/file-content/image-file-signature'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { connectorPostAttempts } from '../external-conversations/connector-post-attempts'
import {
  wakeReplyDrainers,
  type ReplyDrainers
} from '../external-conversations/connector-replies-filled'
import { queueLocalReply } from '../external-conversations/local-connector-replies'
import { ConnectorActError, localTextOnlyRefusal } from '../runtime/rpc/methods/connector-act-error'
import type { LocalConnectorSource } from './admission'

export type OutboundFileItem = {
  readonly path: string
  readonly name: string
  readonly isImage: boolean
  readonly imageMimeType?: ImageFileSignature['mimeType']
}
export type OutboundFileRefusalReason =
  | 'too_large'
  | 'chat_blocks_files'
  | 'permission'
  | 'rejected'
  | 'unreachable'
  | 'unknown_outcome'
export type OutboundFileSendResult = {
  readonly sent: number
  readonly failed?: OutboundFileRefusalReason
}

type SenderHost = {
  bridge: {
    sendFiles(
      externalId: string,
      replyId: string,
      files: readonly OutboundFileItem[]
    ): Promise<OutboundFileSendResult>
  }
}

const MB = 1024 * 1024
const LOCAL_FILE_OUT_LIMITS: Record<
  LocalConnectorSource,
  { maxBytes: number; maxImageBytes: number }
> = {
  lark: { maxBytes: 30 * MB, maxImageBytes: 10 * MB },
  telegram: { maxBytes: 50 * MB, maxImageBytes: 10 * MB },
  imessage: { maxBytes: 50 * MB, maxImageBytes: 50 * MB }
}
const isLocal = (s: ConnectorSource): s is LocalConnectorSource =>
  s === 'lark' || s === 'telegram' || s === 'imessage'

async function sniffImageMime(filePath: string): Promise<ImageFileSignature['mimeType'] | null> {
  const fh = await open(filePath, 'r')
  try {
    const head = Buffer.alloc(IMAGE_SIGNATURE_BYTES)
    const { bytesRead } = await fh.read(head, 0, IMAGE_SIGNATURE_BYTES, 0)
    return detectImageFileSignature(head.subarray(0, bytesRead))?.mimeType ?? null
  } finally {
    await fh.close()
  }
}

function refusalFor(
  source: LocalConnectorSource,
  name: string,
  reason: OutboundFileRefusalReason,
  textState: 'none' | 'queued' | 'posted',
  postedFiles: readonly string[]
): ConnectorActError {
  const s = CONNECTOR_SOURCE_NAMES[source]
  const posted = [
    ...(textState === 'posted' ? ['the text'] : []),
    ...(postedFiles.length > 0 ? [postedFiles.join(', ')] : [])
  ]
  const none = posted.length === 0 && textState === 'none'
  const tail =
    posted.length > 0
      ? ` Already posted: ${posted.join(' and ')}${reason === 'unknown_outcome' ? '.' : '; send only the rest.'}`
      : textState === 'queued'
        ? ' Queued: the text; send only the rest.'
        : reason === 'unreachable' || reason === 'unknown_outcome'
          ? ''
          : ' Nothing was posted.'
  const [code, head]: [ConnectorActError['code'], string] =
    reason === 'permission'
      ? [
          'connector_refused',
          `${s} refused ${name}: ask your owner to check the app's file permissions in ${s}.`
        ]
      : reason === 'unreachable'
        ? [
            'connector_unavailable',
            `Couldn't reach ${s} to send ${name}; ${none ? 'nothing was posted. Try again in a moment.' : 'try again in a moment.'}`
          ]
        : reason === 'unknown_outcome'
          ? [
              'connector_post_unknown',
              `${s} didn't finish answering while sending ${name}, so it may have been sent. Check the chat before trying again.`
            ]
          : reason === 'chat_blocks_files'
            ? ['connector_refused', `This ${s} chat doesn't allow sending files (${name}).`]
            : ['connector_refused', `${s} refused ${name}.`]
  return new ConnectorActError(code, `${head}${tail}`)
}

/** Each file checked against the connector's limits, so a bad one refuses before anything posts. */
export async function prepareOutboundFiles(
  source: LocalConnectorSource,
  files: readonly { path: string; name: string }[]
): Promise<OutboundFileItem[]> {
  const limits = LOCAL_FILE_OUT_LIMITS[source]
  const prepared: OutboundFileItem[] = []
  for (const f of files) {
    const info = await stat(f.path).catch(() => null)
    const bad = !info
      ? 'file not found'
      : !info.isFile()
        ? 'not a regular file'
        : info.size === 0
          ? 'the file is empty'
          : info.size > limits.maxBytes
            ? `too large (${(info.size / MB).toFixed(1)} MB); ${CONNECTOR_SOURCE_NAMES[source]} accepts files up to ${limits.maxBytes / MB} MB`
            : null
    if (bad) {
      throw new ConnectorActError(
        'connector_invalid_request',
        `Can't send ${f.name}: ${bad}. Nothing was posted.`
      )
    }
    const imageMime = info!.size <= limits.maxImageBytes ? await sniffImageMime(f.path) : null
    prepared.push({
      path: f.path,
      name: f.name,
      isImage: imageMime !== null,
      ...(imageMime ? { imageMimeType: imageMime } : {})
    })
  }
  return prepared
}

/** Validates files, drains earlier queued words via the connector, and sends files synchronously. */
export async function sendLocalFiles(input: {
  runtime: ReplyDrainers & {
    larkHost?: SenderHost | null
    larkHostLifecycle?: { startIfConfigured(): Promise<SenderHost | null> } | null
    telegramHost?: SenderHost | null
    telegramHostLifecycle?: { startIfConfigured(): Promise<SenderHost | null> } | null
    imessageHost?: SenderHost | null
  }
  journal: ConnectorReplyJournal | null | undefined
  paneKey: string
  replyId: string
  target: { key: { source: ConnectorSource; externalId: string }; place?: string; turnId: number }
  text?: string
  files: readonly { path: string; name: string }[]
}): Promise<{ status: 'posted'; place?: string; local: true; files: number; posts: number }> {
  const { paneKey, replyId, journal, runtime } = input
  const { key, place, turnId } = input.target
  const { source, externalId } = key
  if (!isLocal(source)) {
    throw localTextOnlyRefusal(source)
  }
  const prepared = await prepareOutboundFiles(source, input.files)
  const [liveHost, lifecycle] =
    source === 'lark'
      ? [runtime.larkHost, runtime.larkHostLifecycle]
      : source === 'telegram'
        ? [runtime.telegramHost, runtime.telegramHostLifecycle]
        : [runtime.imessageHost, null]
  const host = liveHost ?? (await lifecycle?.startIfConfigured().catch(() => null))
  if (!host) {
    throw refusalFor(source, prepared[0]!.name, 'unreachable', 'none', [])
  }
  const text = input.text?.trim()
  if (text) {
    await queueLocalReply(journal, { paneKey, replyId, key, text: input.text!, turnId })
    wakeReplyDrainers(runtime)
  }
  const { sent, failed } = await host.bridge.sendFiles(externalId, replyId, prepared)
  if (sent > 0 || failed === 'unknown_outcome') {
    connectorPostAttempts.attempted(paneKey, replyId, externalId)
  }
  if (failed) {
    const postedFiles = prepared.slice(0, sent).map((f) => f.name)
    const textState = !text ? 'none' : sent === 0 && failed === 'unreachable' ? 'queued' : 'posted'
    throw refusalFor(source, prepared[sent]!.name, failed, textState, postedFiles)
  }
  return {
    status: 'posted',
    place,
    local: true,
    files: prepared.length,
    posts: prepared.length
  }
}
