import { randomUUID } from 'node:crypto'
import { lstat, mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isFileMissing } from '#shared/errors/errno-code'
import { readNodeFileWithinLimit } from '#shared/file-content/node-bounded-file-reader'
import {
  durableWriteTempPath,
  writeFileDurableIfCurrent
} from '../../../filesystem/durable-file-write'

export const BROWSER_HOST_CLIENT_IDENTITY_FILE_NAME = 'browser-host-client-identity.json'

const IDENTITY_STORE_VERSION = 1
// Match the wire limit even when the stored value is corrupt.
const MAX_IDENTITY_LENGTH = 256
const MAX_IDENTITY_FILE_BYTES = 4 * 1024

type StoredIdentity = { kind: 'found'; id: string } | { kind: 'missing' | 'replace' | 'preserve' }

export function browserHostClientIdentityPath(profileDirectory: string): string {
  return join(profileDirectory, BROWSER_HOST_CLIENT_IDENTITY_FILE_NAME)
}

/** Persist the host ID so relaunches do not fence existing leases and drop their pages. */
export async function readOrCreateBrowserHostClientId(profileDirectory: string): Promise<string> {
  const filePath = browserHostClientIdentityPath(profileDirectory)
  const stored = await readStoredBrowserHostClientId(filePath)
  if (stored.kind === 'found') {
    return stored.id
  }
  const minted = randomUUID()
  if (stored.kind === 'preserve') {
    console.warn('[browser-client-host] unreadable or newer hosting identity, using a temporary ID')
    return minted
  }
  try {
    await mkdir(dirname(filePath), { recursive: true })
    let id: string = minted
    const published = await writeFileDurableIfCurrent(
      durableWriteTempPath(filePath),
      filePath,
      `${JSON.stringify({ version: IDENTITY_STORE_VERSION, browserHostClientId: minted })}\n`,
      async () => {
        // Desktop startup already holds the profile lock. Recheck for external changes during staging.
        const current = await readStoredBrowserHostClientId(filePath)
        if (current.kind === 'found') {
          id = current.id
        }
        return current.kind === stored.kind && canReplaceIdentity(filePath, current)
      }
    )
    if (!published && id === minted) {
      console.warn(
        '[browser-client-host] could not replace the hosting identity, using a temporary ID'
      )
    }
    return id
  } catch (error) {
    // An unwritable profile can still host pages with an ephemeral ID.
    console.warn('[browser-client-host] could not persist the hosting identity:', error)
  }
  return minted
}

async function canReplaceIdentity(filePath: string, current: StoredIdentity): Promise<boolean> {
  if (current.kind !== 'missing' && current.kind !== 'replace') {
    return false
  }
  try {
    return (await lstat(filePath)).isFile() && current.kind === 'replace'
  } catch (error) {
    return isFileMissing(error) && current.kind === 'missing'
  }
}

async function readStoredBrowserHostClientId(filePath: string): Promise<StoredIdentity> {
  let raw: string
  try {
    const { buffer, stats } = await readNodeFileWithinLimit(filePath, MAX_IDENTITY_FILE_BYTES, {
      regularFileOnly: true
    })
    if (buffer.length !== stats.size) {
      return { kind: 'preserve' }
    }
    raw = buffer.toString('utf8')
  } catch (error) {
    return isFileMissing(error) ? { kind: 'missing' } : { kind: 'preserve' }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { kind: 'replace' }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { kind: 'replace' }
  }
  const version = 'version' in parsed ? parsed.version : undefined
  if (typeof version === 'number' && version > IDENTITY_STORE_VERSION) {
    return { kind: 'preserve' }
  }
  if (version !== IDENTITY_STORE_VERSION) {
    return { kind: 'replace' }
  }
  const identity = 'browserHostClientId' in parsed ? parsed.browserHostClientId : undefined
  return typeof identity === 'string' &&
    identity.length > 0 &&
    identity.length <= MAX_IDENTITY_LENGTH
    ? { kind: 'found', id: identity }
    : { kind: 'replace' }
}
