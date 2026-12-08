import { createDecipheriv, createHash } from 'node:crypto'
import { dirname, join } from 'node:path'
import { readNodeFileWithinLimit } from '../../shared/file-content/node-bounded-file-reader'
import type { ZcodeCredentialHost } from './zcode-v2-plan-credentials'

function digest(value: string | Buffer): Buffer {
  return createHash('sha256').update(value).digest()
}

function openCredential(payload: string, key: Buffer): string {
  const parts = payload.split('.')
  if (parts.length !== 3 || parts.some((part) => !/^[A-Za-z0-9_-]*$/.test(part))) {
    throw new Error('Invalid credential')
  }
  const [iv, authTag, ciphertext] = parts.map((part) => Buffer.from(part, 'base64url'))
  if (!iv || !authTag || !ciphertext || iv.length !== 12 || authTag.length !== 16) {
    throw new Error('Invalid credential')
  }
  const cipher = createDecipheriv('aes-256-gcm', key, iv)
  cipher.setAuthTag(authTag)
  return Buffer.concat([cipher.update(ciphertext), cipher.final()]).toString('utf8')
}

async function readManagedKey(
  host: ZcodeCredentialHost,
  credentialPath: string,
  store: Record<string, string>
): Promise<Buffer> {
  const secret = host.env.ZCODE_CREDENTIAL_SECRET
  const explicitPath = host.env.ZCODE_CREDENTIAL_SECRET_FILE
  if (secret && explicitPath) {
    throw new Error('Conflicting credential secret sources')
  }
  if (secret) {
    return digest(secret)
  }
  const directory = dirname(credentialPath)
  if (!explicitPath) {
    // An OS-owned store cannot silently switch to a stray managed-secret file.
    if (Object.values(store).some((value) => value.startsWith('enc:v2:os:'))) {
      throw new Error('Unsupported credential secret source')
    }
    const sourceMarker = await readNodeFileWithinLimit(join(directory, 'credential-source'), 16, {
      regularFileOnly: true
    }).catch((error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return null
      }
      throw error
    })
    if (sourceMarker !== null) {
      throw new Error('Unsupported credential secret source')
    }
  }
  const { buffer, stats } = await readNodeFileWithinLimit(
    explicitPath || join(directory, 'credential-secret'),
    4096,
    { regularFileOnly: true }
  )
  if (!explicitPath && host.platform !== 'win32' && (stats.mode & 0o077) !== 0) {
    throw new Error('Credential secret file is not private')
  }
  const value = buffer.toString('utf8')
  const length = Buffer.byteLength(value, 'utf8')
  if (length < 32 || length > 4096) {
    throw new Error('Invalid credential secret file')
  }
  return digest(value)
}

// Read-only wire compatibility with ZCode 82a618d systemCredentialCipher.ts.
export function createZcodeCredentialDecryptor(
  host: ZcodeCredentialHost,
  credentialPath: string,
  store: Record<string, string>
): (value: string) => Promise<string> {
  let managedKey: Promise<Buffer> | undefined
  return async (value) => {
    if (value.startsWith('enc:v1:')) {
      const secret =
        host.env.ZCODE_CREDENTIAL_SECRET?.trim() ||
        `zcode-credential-fallback:${host.platform}:${host.home}:${host.username}`
      return openCredential(value.slice(7), digest(secret))
    }
    if (!value.startsWith('enc:')) {
      return value
    }
    const match = /^enc:v2:env:([a-f0-9]{24}):(.+)$/.exec(value)
    if (!match) {
      throw new Error('Unsupported credential ciphertext')
    }
    const key = await (managedKey ??= readManagedKey(host, credentialPath, store))
    if (digest(key).toString('hex').slice(0, 24) !== match[1]) {
      throw new Error('Credential key fingerprint does not match')
    }
    return openCredential(match[2], key)
  }
}
