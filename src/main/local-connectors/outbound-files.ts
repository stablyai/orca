// Shared outbound file owner for local connectors: validates files, orders after queued words, and maps refusals.
import { open, stat } from 'node:fs/promises'
import { CONNECTOR_REPLY_MAX_FILES } from '../../shared/connector-action-contract'
import {
  CONNECTOR_SOURCE_NAMES,
  type ConnectorSource
} from '../../shared/connectors/external-conversation-link'
import {
  detectImageFileSignature,
  IMAGE_SIGNATURE_BYTES
} from '../../shared/file-content/image-file-signature'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { connectorPostAttempts } from '../external-conversations/connector-post-attempts'
import {
  wakeReplyDrainers,
  type ReplyDrainers
} from '../external-conversations/connector-replies-filled'
import { queueLocalReply } from '../external-conversations/local-connector-replies'
import { ConnectorActError, localTextOnlyRefusal } from '../runtime/rpc/methods/connector-act-error'
import { LOCAL_CONNECTOR_CAPABILITIES, type LocalConnectorSource } from './capabilities'
import type {
  ChatAdapter,
  OutboundFileItem,
  OutboundFileRefusalReason,
  OutboundFileSendResult
} from './chat-adapter'

type FileSender = Pick<Required<ChatAdapter>, 'sendFiles'>
type SenderHost = FileSender | { bridge: FileSender }

const MB = 1024 * 1024
const mb = (n: number): string => (n % MB === 0 ? `${n / MB} MB` : `${(n / MB).toFixed(1)} MB`)
const isLocal = (s: ConnectorSource): s is LocalConnectorSource =>
  s === 'lark' || s === 'telegram' || s === 'imessage'

async function sniffIsImage(filePath: string): Promise<boolean> {
  const fh = await open(filePath, 'r')
  try {
    const head = Buffer.alloc(IMAGE_SIGNATURE_BYTES)
    const { bytesRead } = await fh.read(head, 0, IMAGE_SIGNATURE_BYTES, 0)
    return detectImageFileSignature(head.subarray(0, bytesRead)) !== null
  } finally {
    await fh.close()
  }
}

function refusalFor(
  source: LocalConnectorSource,
  name: string,
  reason: OutboundFileRefusalReason,
  maxBytes: number,
  nonePosted: boolean
): ConnectorActError {
  const s = CONNECTOR_SOURCE_NAMES[source]
  const none = nonePosted ? ' Nothing was posted.' : ''
  const [code, msg]: [ConnectorActError['code'], string] =
    reason === 'too_large'
      ? [
          'connector_invalid_request',
          `Can't send ${name}: ${s} accepts files up to ${mb(maxBytes)}.${none}`
        ]
      : reason === 'chat_blocks_files'
        ? [
            'connector_refused',
            `This ${s} chat doesn't allow sending files.${none} Share the key details in text instead.`
          ]
        : reason === 'permission'
          ? [
              'connector_refused',
              `${s} refused ${name}: check the app's file permissions in ${s} and try again.${none}`
            ]
          : reason === 'rejected'
            ? ['connector_refused', `${s} refused ${name}.${none}`]
            : reason === 'unreachable'
              ? [
                  'connector_unavailable',
                  `Couldn't reach ${s} to send ${name}; ${nonePosted ? 'nothing was posted. Try again in a moment.' : 'try again in a moment.'}`
                ]
              : [
                  'connector_post_unknown',
                  `${s} didn't finish answering while sending ${name}, so it may have been sent. Check the chat before trying again.`
                ]
  return new ConnectorActError(code, msg)
}

/** Validates files, drains earlier queued words via the connector, and sends files synchronously. */
export async function sendLocalFiles(input: {
  runtime: ReplyDrainers & {
    larkHost?: SenderHost | null
    larkHostLifecycle?: { startIfConfigured(): Promise<SenderHost | null> } | null
  }
  journal: ConnectorReplyJournal | null | undefined
  paneKey: string
  replyId: string
  target: { key: { source: ConnectorSource; externalId: string }; place?: string; turnId: number }
  text?: string
  files: readonly { path: string; name: string }[]
  sender?: FileSender
}): Promise<{ status: 'posted'; place?: string; local: true; files: number; posts: number }> {
  const { key, place, turnId } = input.target
  const { source, externalId } = key
  const limits = isLocal(source) ? LOCAL_CONNECTOR_CAPABILITIES[source].fileOut : null
  if (!isLocal(source) || !limits) {
    throw localTextOnlyRefusal(source)
  }
  if (input.files.length > CONNECTOR_REPLY_MAX_FILES) {
    throw new ConnectorActError(
      'connector_invalid_request',
      `A reply takes up to ${CONNECTOR_REPLY_MAX_FILES} files; send the rest in another reply.`
    )
  }
  const s = CONNECTOR_SOURCE_NAMES[source]
  const prepared: OutboundFileItem[] = []
  for (const [index, f] of input.files.entries()) {
    const info = await stat(f.path).catch(() => null)
    const bad = !info
      ? 'file not found'
      : !info.isFile()
        ? 'not a regular file'
        : info.size === 0
          ? 'the file is empty'
          : info.size > limits.maxBytes
            ? `too large (${mb(info.size)}); ${s} accepts files up to ${mb(limits.maxBytes)}`
            : null
    if (bad || !info) {
      throw new ConnectorActError(
        'connector_invalid_request',
        `Can't send ${f.name}: ${bad ?? 'file not found'}. Nothing was posted.`
      )
    }
    const isImage = info.size <= limits.maxImageBytes && (await sniffIsImage(f.path))
    prepared.push({ index, path: f.path, name: f.name, sizeBytes: info.size, isImage })
  }
  const host =
    input.sender ??
    (source === 'lark'
      ? (input.runtime.larkHost ??
        (await input.runtime.larkHostLifecycle?.startIfConfigured().catch(() => null)))
      : null)
  const sender = host ? ('sendFiles' in host ? host : host.bridge) : null
  if (!sender) {
    throw refusalFor(source, prepared[0]!.name, 'unreachable', limits.maxBytes, true)
  }
  const hasText = Boolean(input.text?.trim())
  if (hasText && input.text) {
    await queueLocalReply(input.journal, {
      paneKey: input.paneKey,
      replyId: input.replyId,
      key,
      text: input.text,
      turnId
    })
    wakeReplyDrainers(input.runtime)
  }
  const results = await sender.sendFiles(externalId, input.replyId, prepared)
  const failed = results.find((r): r is Extract<OutboundFileSendResult, { ok: false }> => !r.ok)
  const sent = results.filter((r) => r.ok).length
  if (sent > 0 || failed?.reason === 'unknown_outcome') {
    connectorPostAttempts.attempted(input.paneKey, input.replyId, externalId)
  }
  if (failed) {
    throw refusalFor(
      source,
      prepared[failed.index]?.name ?? prepared[0]!.name,
      failed.reason,
      limits.maxBytes,
      sent === 0 && !hasText
    )
  }
  return { status: 'posted', place, local: true, files: prepared.length, posts: prepared.length }
}
