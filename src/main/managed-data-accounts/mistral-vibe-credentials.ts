import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { errnoCodeOrUnknown } from '../../shared/errors/errno-code'
import { stageCredentialFile } from '../credentials/credential-file-io'
import {
  LOCAL_READ_OPEN_FLAGS,
  readLocalFileBounded
} from '../filesystem/local-file-io/local-regular-file-read'
import { parseVibeDotenv, serializeVibeDotenvValue } from './mistral-vibe-dotenv'

const MAX_CREDENTIAL_BYTES = 1024 * 1024
// Vibe 3.2's proxy setup (SUPPORTED_PROXY_VARS) saves only these non-identity keys beside the login.
const PROXY_KEYS = [
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR'
] as const
const PROXY_URL_KEYS = new Set<string>(['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY'])
const LINK_UNSUPPORTED = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV', 'EMLINK'])

/** Names only the setting, never its value: proxy URLs can embed credentials. */
class VibeSettingError extends Error {}

function proxyLines(env: Map<string, string | null>): string[] {
  return PROXY_KEYS.flatMap((key) => {
    const value = env.get(key)
    // Vibe ignores empty .env values.
    if (!value) {
      return []
    }
    const serialized =
      PROXY_URL_KEYS.has(key) && !value.startsWith('http://') && !value.startsWith('https://')
        ? null
        : serializeVibeDotenvValue(value)
    if (!serialized) {
      throw new VibeSettingError(
        `Vibe setup saved ${key} in a form Orca cannot copy. Use a plain value${PROXY_URL_KEYS.has(key) ? ' starting with http:// or https://' : ''} without line breaks or \${...} references, then run setup again.`
      )
    }
    return [`${key}=${serialized}`]
  })
}

function publicationError(error: unknown): Error {
  const code = errnoCodeOrUnknown(error)
  if (
    LINK_UNSUPPORTED.has(code) &&
    error instanceof Error &&
    'syscall' in error &&
    error.syscall === 'link'
  ) {
    return new Error(
      "Could not save Vibe credentials: the Orca profile's file system does not support hard links, which Orca needs to publish credentials without replacing existing files. Keep the Orca profile on a local volume such as APFS, ext4 or NTFS, then run setup again."
    )
  }
  if (code === 'EEXIST') {
    return new Error(
      'Could not save Vibe credentials because the new account folder already contains them. Run setup again.'
    )
  }
  if (code === 'ENOSPC' || code === 'EDQUOT') {
    return new Error(
      'Could not save Vibe credentials because the disk is full. Free space, then run setup again.'
    )
  }
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
    return new Error(
      'Could not save Vibe credentials because Orca cannot write to its profile folder. Check that the Orca profile is writable, then run setup again.'
    )
  }
  if (code === 'unknown' && process.platform === 'win32') {
    return new Error(
      'Could not save Vibe credentials because Windows could not confirm private file permissions. Keep the Orca profile on a local NTFS volume, then run setup again.'
    )
  }
  return new Error('Could not securely save Vibe credentials.')
}

async function readCredential(home: string, name: string): Promise<string> {
  const path = join(home, name)
  const expected = await lstat(path, { bigint: true })
  if (
    !expected.isFile() ||
    expected.size > MAX_CREDENTIAL_BYTES ||
    (!constants.O_NOFOLLOW && expected.ino === 0n)
  ) {
    throw new Error('Invalid Vibe credential file')
  }
  const handle = await open(path, LOCAL_READ_OPEN_FLAGS | (constants.O_NOFOLLOW ?? 0))
  try {
    const actual = await handle.stat({ bigint: true })
    if (
      !actual.isFile() ||
      actual.dev !== expected.dev ||
      actual.ino !== expected.ino ||
      actual.size > MAX_CREDENTIAL_BYTES
    ) {
      throw new Error('Invalid Vibe credential file')
    }
    return (await readLocalFileBounded(handle, MAX_CREDENTIAL_BYTES, Number(actual.size))).toString(
      'utf8'
    )
  } finally {
    await handle.close()
  }
}

async function readOptionalCredential(home: string, name: string): Promise<string> {
  try {
    return await readCredential(home, name)
  } catch (error) {
    if (errnoCodeOrUnknown(error) === 'ENOENT') {
      return ''
    }
    throw error
  }
}

export async function captureMistralVibeCredentials(
  source: string,
  destination: string
): Promise<string[]> {
  const files: Record<string, string> = {}
  try {
    const mechanism = z
      .object({ mechanism: z.enum(['api_key', 'oidc']) })
      .parse(JSON.parse(await readCredential(source, 'auth_mechanism.json'))).mechanism
    files['auth_mechanism.json'] = JSON.stringify({ version: 1, mechanism, source: 'explicit' })
    const env = parseVibeDotenv(
      mechanism === 'api_key'
        ? await readCredential(source, '.env')
        : await readOptionalCredential(source, '.env')
    )
    const lines: string[] = []
    if (mechanism === 'api_key') {
      const key = env.get('MISTRAL_API_KEY')
      const serialized = key?.trim() ? serializeVibeDotenvValue(key) : null
      if (!serialized) {
        throw new Error('Missing API key')
      }
      lines.push(`MISTRAL_API_KEY=${serialized}`)
    } else {
      const content = await readCredential(source, 'oidc_tokens.json')
      const store = z
        .object({
          version: z.literal(1),
          entries: z.object({ 'cli-oidc:v1:tokens': z.string() }).strict()
        })
        .parse(JSON.parse(content))
      z.object({
        version: z.literal(1),
        issuer: z.string().min(1),
        client_id: z.string().min(1),
        audience: z.string(),
        subject: z.string().min(1),
        access_token: z.string().min(1),
        refresh_token: z.string().nullable(),
        id_token: z.string().min(1),
        expires_at: z.number()
      }).parse(JSON.parse(store.entries['cli-oidc:v1:tokens']))
      files['oidc_tokens.json'] = JSON.stringify(store)
    }
    lines.push(...proxyLines(env))
    if (lines.length) {
      files['.env'] = `${lines.join('\n')}\n`
    }
  } catch (error) {
    if (error instanceof VibeSettingError) {
      throw error
    }
    // Parser errors can include credentials.
    throw new Error('Vibe login did not save supported credentials. Run setup again.')
  }
  try {
    for (const [name, content] of Object.entries(files)) {
      await stageCredentialFile(join(destination, name), content, {
        createDirectory: true,
        exclusive: true,
        requirePrivateWindowsFile: true
      })
    }
  } catch (error) {
    throw publicationError(error)
  }
  return ['mistral']
}
