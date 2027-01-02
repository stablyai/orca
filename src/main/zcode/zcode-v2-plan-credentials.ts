import { createDecipheriv, createHash } from 'node:crypto'
import { homedir, platform, userInfo } from 'node:os'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { readNodeFileSyncWithinLimit } from '../../shared/file-content/node-bounded-file-reader'
import { withoutByteOrderMark } from '../../shared/text/byte-order-mark'
import { ZCODE_PLAN_SITE_BASE_URLS } from '../../shared/agent-accounts/usage-credentials/zcode-plan-sites'
import { readSupportedZcodeV2Selection } from './zcode-v2-personal-overlay'

const MAX_V2_FILE_BYTES = 4 * 1024 * 1024
const MIN_SECRET_FILE_BYTES = 32
const MAX_SECRET_FILE_BYTES = 4096
const BASE64URL_PART_PATTERN = /^[A-Za-z0-9_-]*$/
const KEY_FINGERPRINT_PATTERN = /^[a-f0-9]{24}$/

class ZcodeOsKeychainCredentialError extends Error {}

const credentialSchema = lazyZodSchema(() => z.record(z.string(), z.string()))
const sites = new Map([
  ['account:zai-individual-coding-plan', 'zai'],
  ['account:bigmodel-individual-coding-plan', 'bigmodel']
] as const)

export type ZcodeCredentialHost = {
  home: string
  platform: string
  username: string
  env: NodeJS.ProcessEnv
}

export type ZcodeV2PlanCredential =
  | { status: 'absent' }
  | { status: 'unavailable'; reason?: 'unsupported-rules' }
  | { status: 'error'; reason?: 'os-keychain' }
  | { status: 'ok'; apiKey: string; baseUrl: string; identity: string; configPath: string }

export function localZcodeCredentialHost(): ZcodeCredentialHost {
  let username = 'unknown'
  try {
    username = userInfo().username
  } catch {
    // Upstream uses the same fallback in sandboxed hosts.
  }
  return { home: homedir(), platform: platform(), username, env: process.env }
}

function userPath(value: string, home: string): string {
  if (value === '~') {
    return home
  }
  return value.startsWith('~/') ? join(home, value.slice(2)) : resolve(value)
}

function sha256(value: string | Buffer): Buffer {
  return createHash('sha256').update(value).digest()
}

function openAesGcm(payload: string, key: Buffer): string {
  const parts = payload.split('.')
  if (parts.length !== 3 || parts.some((part) => !BASE64URL_PART_PATTERN.test(part))) {
    throw new Error('Invalid credential')
  }
  const [nonce, tag, ciphertext] = parts
  if (!nonce || !tag || ciphertext === undefined) {
    throw new Error('Invalid credential')
  }
  const iv = Buffer.from(nonce, 'base64url')
  const authTag = Buffer.from(tag, 'base64url')
  if (iv.length !== 12 || authTag.length !== 16) {
    throw new Error('Invalid credential')
  }
  const cipher = createDecipheriv('aes-256-gcm', key, iv)
  cipher.setAuthTag(authTag)
  return Buffer.concat([
    cipher.update(Buffer.from(ciphertext, 'base64url')),
    cipher.final()
  ]).toString('utf8')
}

// Read-only enc:v1 and enc:v2:env compatibility with upstream ZCode systemCredentialCipher.ts.
function decryptCredentialValue(
  value: string,
  host: ZcodeCredentialHost,
  getManagedKey: () => { key: Buffer; fingerprint: string }
): string {
  if (value.startsWith('enc:v2:')) {
    const parts = value.slice(7).split(':')
    if (
      parts.length !== 3 ||
      (parts[0] !== 'os' && parts[0] !== 'env') ||
      !parts[1] ||
      !KEY_FINGERPRINT_PATTERN.test(parts[1]) ||
      !parts[2]
    ) {
      throw new Error('Invalid credential')
    }
    if (parts[0] === 'os') {
      throw new ZcodeOsKeychainCredentialError('OS keychain credential cannot be read')
    }
    const { key, fingerprint } = getManagedKey()
    if (fingerprint !== parts[1]) {
      throw new Error('Credential key mismatch')
    }
    return openAesGcm(parts[2], key)
  }
  if (value.startsWith('enc:v1:')) {
    const secret =
      host.env.ZCODE_CREDENTIAL_SECRET?.trim() ||
      `zcode-credential-fallback:${host.platform}:${host.home}:${host.username}`
    return openAesGcm(value.slice(7), sha256(secret))
  }
  if (value.startsWith('enc:')) {
    throw new Error('Unsupported credential format')
  }
  return value
}

export function readZcodeV2PlanCredential(
  host = localZcodeCredentialHost()
): ZcodeV2PlanCredential {
  const base = userPath(host.env.ZCODE_DATA_BASE_DIR ?? host.home, host.home)
  const v2Dir = join(base, '.zcode', 'v2')
  const configPath =
    (host.env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE?.trim()
      ? userPath(host.env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE.trim(), host.home)
      : '') || join(v2Dir, 'provider_config.json')
  let rawConfig: string
  try {
    rawConfig = readNodeFileSyncWithinLimit(configPath, MAX_V2_FILE_BYTES, {
      regularFileOnly: true
    }).buffer.toString('utf8')
  } catch (error) {
    return {
      status:
        error instanceof Error && 'code' in error && error.code === 'ENOENT' ? 'absent' : 'error'
    }
  }
  try {
    const selection = readSupportedZcodeV2Selection(JSON.parse(withoutByteOrderMark(rawConfig)))
    if (!selection) {
      return { status: 'unavailable' }
    }
    const site = [...sites].find(([provider]) => provider === selection.providerId)?.[1]
    if (!site) {
      return { status: 'unavailable' }
    }
    if ('unsupportedRules' in selection) {
      return { status: 'unavailable', reason: 'unsupported-rules' }
    }
    const rawStore = readNodeFileSyncWithinLimit(
      join(v2Dir, 'credentials.json'),
      MAX_V2_FILE_BYTES,
      { regularFileOnly: true }
    ).buffer.toString('utf8')
    const store = credentialSchema.parse(JSON.parse(withoutByteOrderMark(rawStore)))
    let cachedManagedKey: { key: Buffer; fingerprint: string } | null = null
    const getManagedKey = (): { key: Buffer; fingerprint: string } => {
      if (cachedManagedKey) {
        return cachedManagedKey
      }
      const envSecret = host.env.ZCODE_CREDENTIAL_SECRET
      const secretFile = host.env.ZCODE_CREDENTIAL_SECRET_FILE
      if (envSecret && secretFile) {
        throw new Error('Conflicting ZCode credential secret sources')
      }
      let secret = envSecret
      if (!secret) {
        const explicit = Boolean(secretFile)
        const secretPath = secretFile
          ? userPath(secretFile, host.home)
          : join(v2Dir, 'credential-secret')
        const { buffer, stats } = readNodeFileSyncWithinLimit(secretPath, MAX_SECRET_FILE_BYTES, {
          regularFileOnly: true
        })
        if (!explicit && host.platform !== 'win32' && (stats.mode & 0o077) !== 0) {
          throw new Error('Insecure ZCode credential secret file permissions')
        }
        if (buffer.length < MIN_SECRET_FILE_BYTES || buffer.length > MAX_SECRET_FILE_BYTES) {
          throw new Error('Invalid ZCode credential secret size')
        }
        secret = buffer.toString('utf8')
      }
      const key = sha256(secret)
      cachedManagedKey = { key, fingerprint: sha256(key).toString('hex').slice(0, 24) }
      return cachedManagedKey
    }
    const rawIdentity = store[`account-provider:${selection.providerId}:identity`]
    if (!rawIdentity) {
      return { status: 'unavailable' }
    }
    const identity = decryptCredentialValue(rawIdentity, host, getManagedKey).trim()
    if (!identity) {
      return { status: 'unavailable' }
    }
    const rawKey =
      store[
        `account-provider:coding-plan:${selection.providerId}:account:${encodeURIComponent(identity)}:api-key`
      ]
    if (!rawKey) {
      return { status: 'unavailable' }
    }
    const apiKey = decryptCredentialValue(rawKey, host, getManagedKey).trim()
    if (!apiKey || /[\r\n]/.test(apiKey)) {
      return { status: 'error' }
    }
    return {
      status: 'ok',
      apiKey,
      baseUrl: ZCODE_PLAN_SITE_BASE_URLS[site],
      identity: JSON.stringify([selection.providerId, identity]),
      configPath
    }
  } catch (error) {
    return error instanceof ZcodeOsKeychainCredentialError
      ? { status: 'error', reason: 'os-keychain' }
      : { status: 'error' }
  }
}
