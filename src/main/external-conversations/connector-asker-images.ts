import { extname } from 'node:path'
import type { ConnectorAsker } from '../../shared/connectors/connector-cloud-contract'
import type { ConnectorActionResponse } from '../../shared/connector-action-contract'
import { detectImageFileSignature } from '../../shared/file-content/image-file-signature'
import type { ConnectorResult } from '../connector-cloud/connector-cloud-request'
import { cancelUnreadResponseBody } from '../lib/unread-response-body'
import { mainSessionFetch } from '../network/main-session-fetch'
import { PI_UNSHRUNK_IMAGE_LIMITS } from '../pi/rpc/prompts/rpc-prompt'

/** The images on a request, saved where a chat's attachments live; each path is one the agent can
 *  read as an image. Never throws: an image that can't be had is left to the agent's own download. */
export type AskerImages = (request: {
  botId: string
  conversation: { source: string; externalId: string }
  asker?: ConnectorAsker
  /** Follow-up messages carried in the same turn; their images share the turn's cap and budget. */
  later?: readonly { asker?: ConnectorAsker }[]
  /** The chat's agent, so auto-attached images stay within its own inline image limits. */
  agent?: string
  signal: AbortSignal
}) => Promise<string[]>

export const MAX_ASKER_IMAGES = 4
export const MAX_ASKER_IMAGE_BYTES = 10 * 1024 * 1024
/** Short of the cloud's lease on the delivery, which resends one not taken in time. */
export const ASKER_IMAGES_BUDGET_MS = 10_000

// A file the request lists under its words, as Orca Cloud writes one: `[image: name, file F0123]`.
const IMAGE_LINE = /^\[image: .+, file ([A-Za-z0-9]{1,64})\]$/
const FILE_LINE = /^\[(?:image|file): .+, file [A-Za-z0-9]{1,64}\]$|^\[file Slack does not show\]$/

/** The ids of the images a request lists, in order, up to the most a turn takes. Only the lines at
 *  its very end are a list: the same words typed higher up are the person's own. */
export function askerImageIds(text: string): string[] {
  const lines = text.trimEnd().split('\n')
  const ids: string[] = []
  for (let index = lines.length - 1; index >= 0 && FILE_LINE.test(lines[index]!); index -= 1) {
    const id = IMAGE_LINE.exec(lines[index]!)?.[1]
    if (id) {
      ids.unshift(id)
    }
  }
  return ids.slice(0, MAX_ASKER_IMAGES)
}

/** The extension of the image these bytes are, or null when they are not one a turn can show. */
export function imageExtension(bytes: Uint8Array): string | null {
  const signature = detectImageFileSignature(bytes)
  return signature ? `.${signature.extension}` : null
}

type Download = { name?: unknown; size?: unknown; url?: unknown; ticket?: unknown }

const isDownload = (value: unknown): value is Download =>
  typeof value === 'object' && value !== null

async function imageBytes(
  download: Download,
  request: typeof fetch,
  maxBytes: number,
  signal: AbortSignal
): Promise<Buffer | null> {
  if (typeof download.url !== 'string' || typeof download.ticket !== 'string') {
    return null
  }
  if (typeof download.size === 'number' && download.size > maxBytes) {
    return null
  }
  // The desktop session can also open local files and custom schemes.
  const protocol = URL.parse(download.url)?.protocol
  if (protocol !== 'https:' && protocol !== 'http:') {
    return null
  }
  const response = await request(download.url, {
    headers: { authorization: `Bearer ${download.ticket}` },
    redirect: 'error',
    signal
  })
  if (!response.ok || !response.body) {
    await cancelUnreadResponseBody(response)
    return null
  }
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    // A file that says no size, or lies about it, still stops here.
    if (size > maxBytes) {
      await response.body.cancel().catch(() => {})
      return null
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

// A call that may not heed the signal still ends with it: the delivery never waits past its budget.
function within<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = (): void => reject(new Error('out of time'))
    if (signal.aborted) {
      stop()
      return
    }
    signal.addEventListener('abort', stop, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop))
  })
}

/** Fetches a bot delivery's head and carried follow-up images; returns empty when unavailable. */
export async function fetchAskerImages(
  askerImages: AskerImages | undefined,
  chat: { bot?: { botId: string }; agent: string },
  conversation: { source: string; externalId: string },
  message: { asker?: ConnectorAsker; later?: readonly { asker?: ConnectorAsker }[] },
  signal: AbortSignal
): Promise<string[]> {
  if (!chat.bot || !askerImages || (!message.asker && !message.later?.length)) {
    return []
  }
  return await askerImages({
    botId: chat.bot.botId,
    conversation,
    asker: message.asker,
    later: message.later,
    agent: chat.agent,
    signal
  }).catch(() => [])
}

/** Fetches a request's images through Orca Cloud, as the bot's own `read --download` would. */
export function connectorAskerImages(deps: {
  /** A read of one file on the request's message, answered with where to stream it from. */
  read: (
    request: {
      botId: string
      ref: string
      fileId: string
      conversation: { source: string; externalId: string }
    },
    signal: AbortSignal
  ) => Promise<ConnectorResult<ConnectorActionResponse> | null>
  store: (name: string, bytes: Buffer) => Promise<string>
  fetch?: typeof fetch
  budgetMs?: number
}): AskerImages {
  return async ({ botId, conversation, asker, later, agent, signal }) => {
    const askers = [
      ...(asker ? [asker] : []),
      ...(later ?? []).flatMap((next) => (next.asker ? [next.asker] : []))
    ]
    const requests: { ref: string; fileId: string }[] = []
    for (const from of askers) {
      if (!from.messageRef) {
        continue
      }
      for (const fileId of askerImageIds(from.text)) {
        requests.push({ ref: from.messageRef, fileId })
        if (requests.length >= MAX_ASKER_IMAGES) {
          break
        }
      }
      if (requests.length >= MAX_ASKER_IMAGES) {
        break
      }
    }
    if (requests.length === 0) {
      return []
    }
    return await collectAskerImages({
      requests,
      agent,
      signal,
      budgetMs: deps.budgetMs,
      store: deps.store,
      fetchOne: async ({ ref, fileId }, limit, bounded) => {
        const answer = await within(
          deps.read({ botId, ref, fileId, conversation }, bounded),
          bounded
        )
        const told = answer?.ok && answer.value.ok ? answer.value.result.download : undefined
        const download = isDownload(told) ? told : undefined
        const bytes =
          download &&
          (await within(
            imageBytes(download, deps.fetch ?? mainSessionFetch, limit, bounded),
            bounded
          ))
        if (!bytes) {
          return null
        }
        const named = typeof download?.name === 'string' ? download.name : ''
        // A name that is only an extension goes by the file id, as before.
        return { name: named.length > extname(named).length ? named : fileId, bytes }
      }
    })
  }
}

/** Per-image and total byte limits for inline turn images, tightened for Pi. */
export function askerImageLimits(agent?: string): {
  maxImageBytes: number
  maxTotalBytes: number
} {
  // Supported Pi before 1.5.1 enforces tighter unshrunk image limits; exceeding them rejects the whole turn.
  const maxImageBytes =
    agent === 'pi'
      ? Math.min(MAX_ASKER_IMAGE_BYTES, PI_UNSHRUNK_IMAGE_LIMITS.image)
      : MAX_ASKER_IMAGE_BYTES
  return {
    maxImageBytes,
    maxTotalBytes:
      agent === 'pi' ? PI_UNSHRUNK_IMAGE_LIMITS.total : MAX_ASKER_IMAGES * MAX_ASKER_IMAGE_BYTES
  }
}

/** Fetches each listed image within the turn's caps and budget into the attachment store; the paths
 *  of those that are images. Shared by every connector, which only says how to fetch one. */
export async function collectAskerImages<R>(p: {
  requests: readonly R[]
  /** One image's name and bytes, at most `maxBytes`; null when it can't be had. */
  fetchOne: (
    request: R,
    maxBytes: number,
    signal: AbortSignal
  ) => Promise<{ name: string; bytes: Uint8Array } | null>
  store: (name: string, bytes: Buffer) => Promise<string>
  agent?: string
  signal: AbortSignal
  budgetMs?: number
}): Promise<string[]> {
  const { maxImageBytes, maxTotalBytes } = askerImageLimits(p.agent)
  let remainingTotalBytes = maxTotalBytes
  const bounded = AbortSignal.any([
    p.signal,
    AbortSignal.timeout(p.budgetMs ?? ASKER_IMAGES_BUDGET_MS)
  ])
  const paths: string[] = []
  for (const request of p.requests.slice(0, MAX_ASKER_IMAGES)) {
    const limit = Math.min(maxImageBytes, remainingTotalBytes)
    // Not started once out of time: `within` would leave a started fetch's rejection unhandled.
    if (limit <= 0 || bounded.aborted) {
      break
    }
    try {
      const got = await within(p.fetchOne(request, limit, bounded), bounded)
      const bytes = got && got.bytes.byteLength <= limit ? Buffer.from(got.bytes) : null
      const extension = bytes && imageExtension(bytes)
      if (!got || !bytes || !extension) {
        continue
      }
      const base = got.name.slice(0, got.name.length - extname(got.name).length) || 'image'
      // The disk is bounded too: a write that hangs must not hold the turn.
      paths.push(await within(p.store(`${base}${extension}`, bytes), bounded))
      remainingTotalBytes -= bytes.byteLength
    } catch {
      // Out of time, or the service or the disk refused: the turn goes on with what it has.
      if (bounded.aborted) {
        break
      }
    }
  }
  return paths
}

/** Each connector's own way to its images, by the conversation's source; `other` for the rest. */
export function askerImagesBySource(
  by: { other: AskerImages } & Partial<Record<string, AskerImages>>
): AskerImages {
  return (request) => (by[request.conversation.source] ?? by.other)(request)
}
