import { join } from 'node:path'
import { readNodeFileWithinLimit } from '../../shared/file-content/node-bounded-file-reader'

const MAX_PI_AUTH_FILE_BYTES = 1024 * 1024

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

async function readPiAuthFile(
  accountDir: string,
  signal?: AbortSignal
): Promise<Record<string, unknown> | null> {
  try {
    const { buffer } = await readNodeFileWithinLimit(
      join(accountDir, 'auth.json'),
      MAX_PI_AUTH_FILE_BYTES,
      { regularFileOnly: true, signal }
    )
    signal?.throwIfAborted()
    const auth: unknown = JSON.parse(buffer.toString('utf8').replace(/^\uFEFF/, ''))
    return isRecord(auth) ? auth : null
  } catch {
    return null
  }
}

/** Providers with a credential Pi's /login saved in auth.json, sorted; [] when it is missing or unreadable. */
export async function piStoredCredentialProviders(accountDir: string): Promise<string[]> {
  const auth = await readPiAuthFile(accountDir)
  return auth ? Object.keys(auth).sort() : []
}

export async function piStoredApiKey(
  accountDir: string,
  provider: string,
  signal?: AbortSignal
): Promise<string | null> {
  const auth = await readPiAuthFile(accountDir, signal)
  const credential = auth?.[provider]
  if (
    !isRecord(credential) ||
    credential.type !== 'api_key' ||
    typeof credential.key !== 'string'
  ) {
    return null
  }
  const key = credential.key.trim()
  // Pi also accepts shell commands and environment templates in this field.
  return key && !key.startsWith('!') && !key.includes('$') ? key : null
}
