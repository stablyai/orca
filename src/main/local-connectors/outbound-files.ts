// Shared outbound file owner for local connectors: validates files, orders after queued words, and maps refusals.
import { open, stat } from 'node:fs/promises'
import {
  CONNECTOR_SOURCE_NAMES,
  type ConnectorSource
} from '#shared/connectors/external-conversation-link'
import { redactPostText } from '#shared/connectors/connector-post-redaction'
import {
  detectImageFileSignature,
  IMAGE_SIGNATURE_BYTES,
  type ImageFileSignature
} from '#shared/file-content/image-file-signature'
import { clipAtWord } from '#shared/text/surrogate-safe-text-slice'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { connectorPostAttempts } from '../external-conversations/connector-post-attempts'
import {
  wakeReplyDrainers,
  type ReplyDrainers
} from '../external-conversations/connector-replies-filled'
import {
  localReplyDeliveryId,
  queueLocalReply
} from '../external-conversations/local-connector-replies'
import {
  ConnectorActError,
  localTextOnlyRefusal
} from '../runtime/rpc/methods/connectors/connector-act-error'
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
  | 'unreadable'
  | 'unreachable'
  | 'unknown_outcome'
  | 'send_separately'
  | 'too_slow'
  | WordsRefusal
/** The words before the files did not arrive, or nobody knows, so no file went after them. */
type WordsRefusal = 'words_refused' | 'words_unknown'
export type OutboundFileSendResult = {
  readonly sent: number
  readonly failed?: OutboundFileRefusalReason
  /** The connector's own words, uncut; shown only for a refusal. */
  readonly failedDetail?: string
  /** The text is there already, whatever becomes of the files. */
  readonly textArrived?: true
}

type SenderHost = {
  bridge: {
    captionFor?(externalId: string, text: string): string | undefined
    sendFiles(
      externalId: string,
      replyId: string,
      files: readonly OutboundFileItem[],
      caption?: string
    ): Promise<OutboundFileSendResult>
  }
}

const MB = 1024 * 1024
const REFUSAL_DETAIL_MAX_CHARS = 200
type FileSource = Exclude<LocalConnectorSource, 'plugin'>
const LOCAL_FILE_OUT_LIMITS: Record<FileSource, { maxBytes: number; maxImageBytes: number }> = {
  lark: { maxBytes: 30 * MB, maxImageBytes: 10 * MB },
  telegram: { maxBytes: 50 * MB, maxImageBytes: 10 * MB },
  imessage: { maxBytes: 50 * MB, maxImageBytes: 50 * MB }
}
/** For an app that says itself how big a file may be; null: it takes none. */
export type LocalFileWay = {
  name: string
  maxBytes: number | null
  /** `id`: also that of its words, which have to be there first. */
  send(
    files: readonly OutboundFileItem[],
    reply: { id: string; hasWords: boolean }
  ): Promise<OutboundFileSendResult>
}
const isLocal = (s: ConnectorSource): s is FileSource =>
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

/** Bounded to one line: the connector's API server can be a custom one. */
function refusalEnding(detail = ''): string {
  const line = clipAtWord(detail, REFUSAL_DETAIL_MAX_CHARS).replace(/\.+$/, '')
  if (!line) {
    return '.'
  }
  return line.endsWith('\u2026') ? `: ${line}` : `: ${line}.`
}

export function outboundFileRefusal(
  s: string,
  name: string,
  reason: OutboundFileRefusalReason,
  textState: 'none' | 'queued' | 'posted' | 'unknown',
  postedFiles: readonly string[],
  detail?: string,
  rest: readonly string[] = []
): ConnectorActError {
  const named = rest.length > 0 ? `: ${rest.join(', ')}` : ''
  const posted = [
    ...(textState === 'posted' ? ['the text'] : []),
    ...(postedFiles.length > 0 ? [postedFiles.join(', ')] : [])
  ]
  const none = posted.length === 0 && textState === 'none'
  const tail =
    posted.length > 0
      ? ` Already posted: ${posted.join(' and ')}${reason === 'unknown_outcome' ? '.' : `; send only the rest${named}.`}`
      : textState === 'queued'
        ? ` Queued: the text; send only the rest${named}.`
        : reason === 'unreachable' || reason === 'unknown_outcome'
          ? ''
          : ' Nothing was posted.'
  const [code, head]: [ConnectorActError['code'], string] =
    reason === 'permission'
      ? [
          'connector_refused',
          `${s} refused ${name}${refusalEnding(detail)} Ask your owner to check the app's file permissions in ${s}.`
        ]
      : reason === 'unreachable'
        ? [
            'connector_unavailable',
            `Couldn't reach ${s} to send ${name}; ${none ? 'nothing was posted. Try again in a moment.' : 'try again in a moment.'}`
          ]
        : reason === 'unknown_outcome'
          ? [
              'connector_post_unknown',
              `${s} didn't finish answering while sending ${name}${textState === 'unknown' ? ' with the text' : ''}, so it may have been sent. Check the chat before trying again.`
            ]
          : reason === 'too_slow'
            ? ['connector_unavailable', `Sending to ${s} took too long, so ${name} was not sent.`]
            : reason === 'chat_blocks_files'
              ? ['connector_refused', `This ${s} chat doesn't allow sending files (${name}).`]
              : reason === 'unreadable'
                ? ['connector_invalid_request', `Can't send ${name}: the file couldn't be read.`]
                : ['connector_refused', `${s} refused ${name}${refusalEnding(detail)}`]
  return new ConnectorActError(code, `${head}${tail}`)
}

function wordsRefusal(
  app: string,
  files: readonly string[],
  reason: WordsRefusal,
  detail?: string
): ConnectorActError {
  const unsent = `Not sent: ${files.join(', ')}.`
  return reason === 'words_refused'
    ? new ConnectorActError(
        'connector_refused',
        `${app} refused the text${refusalEnding(detail)} ${unsent}`
      )
    : new ConnectorActError(
        'connector_post_unknown',
        `${app} didn't finish answering, so the text may have been sent. ${unsent} Check the chat before trying again.`
      )
}

/** Validates one local file against the connector's size limits and sniffs image headers. */
export async function prepareLocalOutboundFile(
  source: FileSource,
  file: { path: string; name: string }
): Promise<PreparedFile> {
  const limits = LOCAL_FILE_OUT_LIMITS[source]
  return limits
    ? prepareFile(CONNECTOR_SOURCE_NAMES[source], limits, file)
    : { ok: false, refusal: 'invalid_args', message: localTextOnlyRefusal(source).message }
}

type PreparedFile =
  | { ok: true; item: OutboundFileItem }
  | { ok: false; refusal: 'invalid_args' | 'too_large'; message: string }

async function prepareFile(
  app: string,
  limits: { maxBytes: number; maxImageBytes: number },
  file: { path: string; name: string }
): Promise<PreparedFile> {
  const info = await stat(file.path).catch(() => null)
  const problem: [refusal: 'invalid_args' | 'too_large', detail: string] | null = !info
    ? ['invalid_args', 'file not found']
    : !info.isFile()
      ? ['invalid_args', 'not a regular file']
      : info.size === 0
        ? ['invalid_args', 'the file is empty']
        : info.size > limits.maxBytes
          ? [
              'too_large',
              `too large (${(info.size / MB).toFixed(1)} MB); ${app} accepts files up to ${Number((limits.maxBytes / MB).toFixed(1))} MB`
            ]
          : null
  if (problem) {
    return { ok: false, refusal: problem[0], message: `Can't send ${file.name}: ${problem[1]}.` }
  }
  const imageMime = info!.size <= limits.maxImageBytes ? await sniffImageMime(file.path) : null
  return {
    ok: true,
    item: {
      path: file.path,
      name: redactPostText(file.name),
      isImage: imageMime !== null,
      ...(imageMime ? { imageMimeType: imageMime } : {})
    }
  }
}

const telegramUploads = new Set<string>()
type SendInput = Parameters<typeof sendLocalFiles>[0]

async function senderOf(
  source: ConnectorSource,
  { runtime }: SendInput
): Promise<SenderHost['bridge'] | null> {
  const { bots } = runtime.parts
  const [liveHost, lifecycle] =
    source === 'lark'
      ? [bots.larkHost, bots.larkHostLifecycle]
      : source === 'telegram'
        ? [bots.telegramHost, bots.telegramHostLifecycle]
        : source === 'imessage'
          ? [bots.imessageHost, null]
          : [null, null]
  const host = liveHost ?? (await lifecycle?.startIfConfigured().catch(() => null))
  return host?.bridge ?? null
}

/** Validates files, drains earlier queued words via the connector, and sends files synchronously. */
export async function sendLocalFiles(input: {
  runtime: ReplyDrainers & {
    parts: {
      bots: {
        larkHost?: SenderHost | null
        larkHostLifecycle?: { startIfConfigured(): Promise<SenderHost | null> } | null
        telegramHost?: SenderHost | null
        telegramHostLifecycle?: { startIfConfigured(): Promise<SenderHost | null> } | null
        imessageHost?: SenderHost | null
        chatAppHostLifecycle?: { filesTo(id: string): LocalFileWay | null } | null
      }
    }
  }
  journal: ConnectorReplyJournal | null | undefined
  paneKey: string
  replyId: string
  target: { key: { source: ConnectorSource; externalId: string }; place?: string; turnId: number }
  text?: string
  files: readonly { path: string; name: string }[]
  /** How many of `files`, in order, the app took; also before a later one's refusal is thrown. */
  onSent?: (count: number) => Promise<void>
}): Promise<{ status: 'posted'; place?: string; local: true; files: number; posts: number }> {
  const { paneKey, replyId, journal, runtime } = input
  const { key, place, turnId } = input.target
  const { source, externalId } = key
  const plugin =
    source === 'plugin' ? runtime.parts.bots.chatAppHostLifecycle?.filesTo(externalId) : undefined
  if (!isLocal(source) && source !== 'plugin') {
    throw localTextOnlyRefusal(source)
  }
  const app = plugin?.name ?? CONNECTOR_SOURCE_NAMES[source]
  if (plugin?.maxBytes === null) {
    throw new ConnectorActError(
      'connector_refused',
      `Nothing was posted: ${app} takes no files from Orca. Say in words that ${input.files[0]!.name} is in Orca.`
    )
  }
  const prepared: OutboundFileItem[] = []
  for (const f of input.files) {
    const check =
      source !== 'plugin'
        ? await prepareLocalOutboundFile(source, f)
        : await prepareFile(app, { maxBytes: plugin?.maxBytes ?? Infinity, maxImageBytes: 0 }, f)
    if (!check.ok) {
      throw new ConnectorActError(
        'connector_invalid_request',
        `${check.message} Nothing was posted.`
      )
    }
    prepared.push(check.item)
  }
  const text = input.text?.trim()
  const reply = { id: localReplyDeliveryId({ paneKey, replyId, turnId }), hasWords: Boolean(text) }
  const bridge = plugin ? null : await senderOf(source, input)
  if (!plugin && !bridge) {
    throw outboundFileRefusal(app, prepared[0]!.name, 'unreachable', 'none', [])
  }
  let caption = text && prepared.length === 1 ? bridge?.captionFor?.(externalId, text) : undefined
  const upload = `${paneKey}\0${replyId}`
  const uploads = caption ? telegramUploads : undefined
  if (uploads && (uploads.has(upload) || connectorPostAttempts.tried(paneKey, replyId))) {
    const message = 'This reply was already tried. Check the chat before trying again.'
    throw new ConnectorActError('connector_post_unknown', message)
  }
  const queueWords = async () => {
    await queueLocalReply(journal, { paneKey, replyId, key, text: input.text!, turnId })
    wakeReplyDrainers(runtime)
  }
  let result: OutboundFileSendResult
  uploads?.add(upload)
  try {
    if (text && !caption) {
      await queueWords()
    }
    result = plugin
      ? await plugin.send(prepared, reply)
      : await bridge!.sendFiles(externalId, replyId, prepared, caption)
    if (caption && result.failed && result.failed !== 'unknown_outcome') {
      await queueWords()
      if (result.failed === 'send_separately') {
        caption = undefined
        result = await bridge!.sendFiles(externalId, replyId, prepared)
      }
    }
  } finally {
    uploads?.delete(upload)
  }
  const { sent, failed, failedDetail, textArrived } = result
  if (sent > 0 || failed === 'unknown_outcome') {
    connectorPostAttempts.attempted(paneKey, replyId, externalId)
  }
  await input.onSent?.(sent)
  if (failed) {
    const names = prepared.map((f) => f.name)
    const rest = names.slice(sent)
    if (failed === 'words_refused' || failed === 'words_unknown') {
      throw wordsRefusal(app, rest, failed, failedDetail)
    }
    const isWaiting = failed === 'unreachable' || failed === 'too_slow'
    const isQueued = sent === 0 && isWaiting && !textArrived
    const state = !text ? 'none' : isQueued || caption ? 'queued' : 'posted'
    const textState = caption && failed === 'unknown_outcome' ? 'unknown' : state
    const posted = names.slice(0, sent)
    throw outboundFileRefusal(
      app,
      rest[0]!,
      failed,
      textState,
      posted,
      failedDetail,
      plugin ? rest : []
    )
  }
  return {
    status: 'posted',
    place,
    local: true,
    files: prepared.length,
    posts: prepared.length
  }
}
