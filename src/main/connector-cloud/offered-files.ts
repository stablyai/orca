// Files a bot offered to somebody in Teams. They wait here, on the bot's computer, until that person accepts.
import { readFile, stat } from 'node:fs/promises'
import { mainSessionFetch } from '../network/main-session-fetch'
import { cancelUnreadResponseBody } from '../lib/unread-response-body'

type OfferedFile = { path: string; size: number }
type FileWanted = { offerId: string; url: string; ticket: string }

const MAX_OFFERED = 200
const SEND_WITHIN_MS = 5 * 60_000
const offered = new Map<string, OfferedFile>()

export function rememberOfferedFile(offerId: string, file: OfferedFile): void {
  offered.set(offerId, file)
  const [oldest] = offered.keys()
  if (offered.size > MAX_OFFERED && oldest !== undefined) {
    offered.delete(oldest)
  }
}

// The person agreed to a file of exactly this size, so a changed one counts as gone.
async function bytesOf(offerId: string): Promise<Uint8Array<ArrayBuffer> | null> {
  const file = offered.get(offerId)
  if (!file || (await stat(file.path).catch(() => null))?.size !== file.size) {
    return null
  }
  const bytes = await readFile(file.path).catch(() => null)
  return bytes?.length === file.size ? new Uint8Array(bytes) : null
}

/** Sends an accepted file to Orca Cloud, or says that it is gone. The cloud names an offer, never a path. */
export async function sendOfferedFile(
  { offerId, url, ticket }: FileWanted,
  request: typeof fetch = mainSessionFetch
): Promise<boolean> {
  const bytes = await bytesOf(offerId)
  const response = await request(url, {
    method: bytes ? 'PUT' : 'DELETE',
    headers: { authorization: `Bearer ${ticket}` },
    ...(bytes ? { body: bytes } : {}),
    redirect: 'error',
    signal: AbortSignal.timeout(SEND_WITHIN_MS)
  })
  await cancelUnreadResponseBody(response)
  if (bytes && response.ok) {
    offered.delete(offerId)
  }
  return bytes !== null && response.ok
}
