import { mkdirSync, readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { isFileMissing } from '#shared/errors/errno-code'
import { durableWriteTempPath, writeFileDurableSync } from '../../../filesystem/durable-file-write'

export const BROWSER_HOST_CLIENT_IDENTITY_FILE_NAME = 'browser-host-client-identity.json'

const IDENTITY_STORE_VERSION = 1
// Match the wire limit even when the stored value is corrupt.
const MAX_IDENTITY_LENGTH = 256

type StoredIdentity = { kind: 'found'; id: string } | { kind: 'replace' | 'preserve' }

export function browserHostClientIdentityPath(profileDirectory: string): string {
  return join(profileDirectory, BROWSER_HOST_CLIENT_IDENTITY_FILE_NAME)
}

/** Persist the host ID so relaunches do not fence existing leases and drop their pages. */
export function readOrCreateBrowserHostClientId(profileDirectory: string): string {
  const filePath = browserHostClientIdentityPath(profileDirectory)
  const stored = readStoredBrowserHostClientId(filePath)
  if (stored.kind === 'found') {
    return stored.id
  }
  const minted = randomUUID()
  if (stored.kind === 'preserve') {
    return minted
  }
  try {
    mkdirSync(dirname(filePath), { recursive: true })
    writeFileDurableSync(
      durableWriteTempPath(filePath),
      filePath,
      `${JSON.stringify({ version: IDENTITY_STORE_VERSION, browserHostClientId: minted })}\n`
    )
  } catch (error) {
    // An unwritable profile can still host pages with an ephemeral ID.
    console.warn('[browser-client-host] could not persist the hosting identity:', error)
  }
  return minted
}

function readStoredBrowserHostClientId(filePath: string): StoredIdentity {
  let raw: string
  try {
    raw = readFileSync(filePath, 'utf-8')
  } catch (error) {
    return isFileMissing(error) ? { kind: 'replace' } : { kind: 'preserve' }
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
  if (typeof version === 'number' && Number.isFinite(version) && version > IDENTITY_STORE_VERSION) {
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
