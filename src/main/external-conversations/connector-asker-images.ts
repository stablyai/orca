import { extname } from 'node:path'
import type { ConnectorAsker } from '../../shared/connectors/connector-cloud-contract'
import type { ConnectorActionResponse } from '../../shared/connector-action-contract'
import {
  isConnectorFileId,
  isConnectorFileType,
  isSlackMessageRef
} from '../../shared/connector-asker-file-validation'
import {
  detectImageFileSignature,
  IMAGE_SIGNATURE_BYTES
} from '../../shared/file-content/image-file-signature'
import { cancelUnreadResponseBody } from '../lib/unread-response-body'
import type { ConnectorResult } from '../connector-cloud/connector-cloud-request'
import { PrioritySemaphore } from '../../shared/concurrency/priority-semaphore'
import { AGENT_SESSION_MESSAGE_IMAGE_MAX_TOTAL_BYTES } from '../../shared/agent-session/agent-session-attachments'
import { PI_UNSHRUNK_IMAGE_LIMITS } from '../pi/rpc/prompts/rpc-prompt'

/** The images on a request, saved where a chat's attachments live; each path is one the agent can
 *  read as an image. Never throws: an image that can't be had is left to the agent's own download. */
export type ConnectorImage = { path: string; fileId: string; bytes: number; earlier: boolean }

export type ReadConnectorImage = (
  request: {
    botId: string
    ref: string
    fileId: string
    conversation: { source: string; externalId: string }
  },
  signal: AbortSignal
) => Promise<ConnectorResult<ConnectorActionResponse> | null>

export type ConnectorDeliveryImageReader = {
  read: ReadConnectorImage
  signal: AbortSignal
}

export type ConnectorImagePreparation = ConnectorDeliveryImageReader & { msLeft: () => number }

export type EarlierImageSpace = {
  count: number
  positions: ReadonlyMap<string, number>
  measureBytes: () => Promise<number>
  bytes?: number
}

export type AskerImages = (request: {
  botId: string
  conversation: { source: string; externalId: string }
  asker?: ConnectorAsker
  /** Follow-up messages carried in the same turn; their images share the turn's cap and budget. */
  later?: readonly { asker?: ConnectorAsker }[]
  /** The chat's agent, so auto-attached images stay within its own inline image limits. */
  agent?: string
  signal: AbortSignal
  preparation?: ConnectorImagePreparation
  directOnly?: boolean
  earlierSpace?: (direct: readonly ConnectorImage[], signal: AbortSignal) => EarlierImageSpace
}) => Promise<ConnectorImage[]>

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
  return [...new Set(ids)].slice(0, MAX_ASKER_IMAGES)
}

type ImageRequest = { ref: string; fileId: string; earlier: boolean }

function* earlierImageRequests(asker: ConnectorAsker | undefined): Generator<ImageRequest> {
  const messages = asker?.earlierOwn?.messages ?? []
  for (const { messageRef, files } of messages.toReversed()) {
    if (!messageRef || !isSlackMessageRef(messageRef)) {
      continue
    }
    for (const { id, type } of files ?? []) {
      if (isConnectorFileId(id) && isConnectorFileType(type) && /^image\//i.test(type)) {
        yield { ref: messageRef, fileId: id, earlier: true }
      }
    }
  }
}

export function hasEarlierImages(source: string, asker: ConnectorAsker | undefined): boolean {
  return source === 'slack' && !earlierImageRequests(asker).next().done
}

function* imageRequests(
  source: string,
  asker: ConnectorAsker | undefined,
  later: readonly { asker?: ConnectorAsker }[],
  directOnly: boolean
): Generator<ImageRequest> {
  for (const from of [asker, ...later.map((next) => next.asker)]) {
    if (from?.messageRef) {
      for (const fileId of askerImageIds(from.text)) {
        yield { ref: from.messageRef, fileId, earlier: false }
      }
    }
  }
  // The cloud never batches a bare mention as a follow-up (connectorDeliveryUnits).
  if (source === 'slack' && !directOnly) {
    yield* earlierImageRequests(asker)
  }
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
  const response = await request(download.url, {
    headers: { authorization: `Bearer ${download.ticket}` },
    signal
  })
  if (!response.ok) {
    await cancelUnreadResponseBody(response)
    return null
  }
  if (!response.body) {
    return null
  }
  const chunks: Uint8Array[] = []
  const prefix = Buffer.alloc(IMAGE_SIGNATURE_BYTES)
  let size = 0
  for await (const chunk of response.body) {
    if (size < IMAGE_SIGNATURE_BYTES) {
      prefix.set(chunk.subarray(0, IMAGE_SIGNATURE_BYTES - size), size)
      if (size + chunk.length >= IMAGE_SIGNATURE_BYTES && !imageExtension(prefix)) {
        return null
      }
    }
    size += chunk.length
    // A file that says no size, or lies about it, still stops here.
    if (size > maxBytes) {
      return null
    }
    chunks.push(chunk)
  }
  return imageExtension(prefix.subarray(0, size)) ? Buffer.concat(chunks, size) : null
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
  signal: AbortSignal,
  options: Pick<Parameters<AskerImages>[0], 'preparation' | 'directOnly' | 'earlierSpace'> = {}
): Promise<ConnectorImage[]> {
  if (!chat.bot || !askerImages || (!message.asker && !message.later?.length)) {
    return []
  }
  return await askerImages({
    botId: chat.bot.botId,
    conversation,
    asker: message.asker,
    later: message.later,
    agent: chat.agent,
    signal,
    ...options
  }).catch(() => [])
}

/** Fetches a request's images through Orca Cloud, as the bot's own `read --download` would. */
export function connectorAskerImages(deps: {
  /** A read of one file on the request's message, answered with where to stream it from. */
  read: ReadConnectorImage
  store: (name: string, bytes: Buffer) => Promise<string>
  fetch?: typeof fetch
  budgetMs?: number
}): AskerImages {
  const staging = new PrioritySemaphore(MAX_ASKER_IMAGES)
  return async ({
    botId,
    conversation,
    asker,
    later = [],
    agent,
    signal,
    preparation,
    directOnly = false,
    earlierSpace
  }) => {
    const requests = imageRequests(conversation.source, asker, later, directOnly)
    const first = requests.next()
    if (first.done) {
      return []
    }
    // Supported Pi before 1.5.1 enforces tighter unshrunk image limits; exceeding them rejects the whole turn.
    const maxImageBytes =
      agent === 'pi'
        ? Math.min(MAX_ASKER_IMAGE_BYTES, PI_UNSHRUNK_IMAGE_LIMITS.image)
        : MAX_ASKER_IMAGE_BYTES
    let remainingTotalBytes =
      agent === 'pi' ? PI_UNSHRUNK_IMAGE_LIMITS.total : AGENT_SESSION_MESSAGE_IMAGE_MAX_TOTAL_BYTES
    const budgetMs = Math.min(
      deps.budgetMs ?? ASKER_IMAGES_BUDGET_MS,
      preparation?.msLeft() ?? Infinity
    )
    if (budgetMs < 1) {
      return []
    }
    const bounded = AbortSignal.any([
      signal,
      ...(preparation ? [preparation.signal] : []),
      AbortSignal.timeout(Math.floor(budgetMs))
    ])
    const images: ConnectorImage[] = []
    const seen = new Set<string>()
    let reserved: EarlierImageSpace | undefined
    let attempts = 0
    for (let next = first; !next.done && attempts < MAX_ASKER_IMAGES; next = requests.next()) {
      const { ref, fileId, earlier } = next.value
      if (seen.has(fileId) || bounded.aborted) {
        continue
      }
      seen.add(fileId)
      if (earlier && earlierSpace && !reserved) {
        reserved = earlierSpace(images, bounded)
      }
      if (earlier && reserved?.positions.has(fileId)) {
        continue
      }
      if (earlier && reserved && images.length >= reserved.count) {
        break
      }
      if (earlier && reserved && reserved.bytes === undefined && remainingTotalBytes > 0) {
        try {
          reserved.bytes = await within(reserved.measureBytes(), bounded)
          remainingTotalBytes -= reserved.bytes
        } catch {
          break
        }
      }
      const limit = Math.min(maxImageBytes, remainingTotalBytes)
      if (limit <= 0) {
        break
      }
      attempts += 1
      try {
        const stage = async (): Promise<ConnectorImage | null> => {
          // The permit belongs to the underlying work, even if the delivery's wait ends first.
          const release = preparation ? await staging.acquire(0, bounded) : undefined
          try {
            bounded.throwIfAborted()
            const read = preparation?.read ?? deps.read
            const answer = await read({ botId, ref, fileId, conversation }, bounded)
            const told = answer?.ok && answer.value.ok ? answer.value.result.download : undefined
            const download = isDownload(told) ? told : undefined
            bounded.throwIfAborted()
            const bytes =
              download && (await imageBytes(download, deps.fetch ?? fetch, limit, bounded))
            const extension = bytes && imageExtension(bytes)
            if (!bytes || !extension) {
              return null
            }
            bounded.throwIfAborted()
            const named = typeof download?.name === 'string' ? download.name : fileId
            const base = named.slice(0, named.length - extname(named).length) || fileId
            const path = await deps.store(`${base}${extension}`, bytes)
            return { path, fileId, bytes: bytes.byteLength, earlier }
          } finally {
            release?.()
          }
        }
        const image = await within(stage(), bounded)
        if (image) {
          images.push(image)
          remainingTotalBytes -= image.bytes
        }
      } catch {
        // Out of time, or the cloud or the disk refused: the turn goes on with what it has.
        if (bounded.aborted) {
          break
        }
      }
    }
    return images
  }
}
