import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parseEnv } from 'node:util'
import { runProcess } from '@orca/process-host'
import { secretServiceProcessEnvironment } from '../../../linux-secret-service/session-bus-environment'
import { loadWindowsSecurityAsync } from '../../../../shared/secure-storage/windows-security-addon'

// Vibe stores secrets with Python keyring: API keys under (service, env var name), its OIDC sign-in in its own slot.
const API_KEY_ENV = 'MISTRAL_API_KEY'
const API_KEY_SERVICES = ['ai.mistral.vibe', 'vibe'] as const
const OIDC_SERVICE = 'ai.mistral.vibe.oidc'
const OIDC_ENTRY = 'cli-oidc:v1:tokens'
const KEYRING_TIMEOUT_MS = 5_000
// Mistral keys are opaque alphanumerics; Windows reads cannot check the entry's user, so shape gates it.
const API_KEY_SHAPE = /^[A-Za-z0-9_-]{20,200}$/

export type MistralVibeOidcSession = {
  idToken: string
  idTokenExpiresAt: number | null
  organizationId: string
  workspaceId: string
}

export type MistralVibeCredential =
  | { kind: 'api-key'; apiKey: string; source: 'env' | 'dotenv' | 'keyring' }
  | { kind: 'oidc'; session: MistralVibeOidcSession }
  /** Signed in with OIDC but Vibe has not yet stored the workspace the token acts in. */
  | { kind: 'oidc-without-tenant' }
  /** macOS: the OIDC item exists, but its ACL trusts only Vibe's Python, so reading it would prompt. */
  | { kind: 'oidc-unreadable' }

export type MistralVibeCredentialRead =
  | { status: 'missing' }
  | { status: 'error' }
  | { status: 'ok'; credential: MistralVibeCredential }

export function isJsonRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function getMistralVibeHome(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.VIBE_HOME?.trim()
  return override ? override : join(homedir(), '.vibe')
}

export function parseMistralApiKeyFromDotenv(raw: string): string | null {
  return parseEnv(raw)[API_KEY_ENV]?.trim() || null
}

function decodeWindowsKeyringBlob(bytes: Uint8Array): string | null {
  // Python keyring's Windows backend writes the secret as UTF-16LE.
  if (bytes.byteLength % 2 !== 0) {
    return null
  }
  try {
    return new TextDecoder('utf-16le', { fatal: true }).decode(bytes)
  } catch {
    return null
  }
}

async function readWindowsKeyring(service: string, username: string): Promise<string | null> {
  const loaded = await loadWindowsSecurityAsync()
  if ('error' in loaded) {
    throw new Error('The Windows credential store is unavailable')
  }
  // The generic legacy name can belong to another app and the addon cannot check the username.
  const qualified = `${username}@${service}`
  for (const target of service === 'vibe' ? [qualified] : [qualified, service]) {
    let bytes: Uint8Array | null
    try {
      bytes = loaded.addon.readGenericCredential(target)
    } catch (error) {
      // ERROR_NOT_FOUND
      if (error instanceof Error && 'win32Code' in error && error.win32Code === 1168) {
        continue
      }
      throw new Error('The Windows credential store could not be read')
    }
    if (bytes !== null) {
      const decoded = decodeWindowsKeyringBlob(bytes)
      if (decoded !== null) {
        return decoded
      }
    }
  }
  return null
}

async function readMacOSKeychain(
  service: string,
  account: string,
  attributesOnly = false
): Promise<string | null> {
  const result = await runProcess({
    program: '/usr/bin/security',
    args: [
      'find-generic-password',
      '-s',
      service,
      '-a',
      account,
      ...(attributesOnly ? [] : ['-w'])
    ],
    timeoutMs: KEYRING_TIMEOUT_MS,
    maxOutputBytes: 64 * 1024
  })
  if (result.code === 44) {
    return null
  }
  if (result.code !== 0 || result.timedOut || result.signal || result.outputTruncated) {
    throw new Error('The macOS Keychain could not be read')
  }
  return result.stdout.trim()
}

async function readLinuxKeyring(service: string, username: string): Promise<string | null> {
  // `search` without --unlock never prompts a locked keyring on a background poll.
  const result = await runProcess({
    program: 'secret-tool',
    args: ['search', 'service', service, 'username', username],
    env: await secretServiceProcessEnvironment(),
    timeoutMs: KEYRING_TIMEOUT_MS,
    maxOutputBytes: 64 * 1024
  }).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return null
    }
    throw new Error('The Linux keyring could not be read')
  })
  if (result === null) {
    return null
  }
  if (result.timedOut || result.signal || result.outputTruncated) {
    throw new Error('The Linux keyring could not be read')
  }
  if (result.code !== 0) {
    // secret-tool exits 1 when nothing matches.
    if (result.code === 1 && !result.stdout.trim()) {
      return null
    }
    throw new Error('The Linux keyring could not be read')
  }
  const secret = /^secret = (.*)$/m.exec(result.stdout)?.[1]
  if (!secret && /^\[/m.test(result.stdout)) {
    throw new Error('The Linux keyring is locked')
  }
  return secret ?? null
}

function readKeyring(service: string, username: string): Promise<string | null> {
  if (process.platform === 'win32') {
    return readWindowsKeyring(service, username)
  }
  if (process.platform === 'darwin') {
    return readMacOSKeychain(service, username)
  }
  if (process.platform === 'linux') {
    return readLinuxKeyring(service, username)
  }
  return Promise.resolve(null)
}

async function readDotenvApiKey(home: string): Promise<string | null> {
  try {
    return parseMistralApiKeyFromDotenv(await readFile(join(home, '.env'), 'utf-8'))
  } catch {
    return null
  }
}

async function readKeyringApiKey(): Promise<string | null> {
  for (const service of API_KEY_SERVICES) {
    const value = (await readKeyring(service, API_KEY_ENV))?.trim()
    if (value && API_KEY_SHAPE.test(value)) {
      return value
    }
  }
  return null
}

/** Parse Vibe's stored OIDC token slot without exposing anything beyond what a usage read needs. */
export function parseMistralVibeOidcTokens(raw: string): MistralVibeCredential | null {
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isJsonRecord(value)) {
    return null
  }
  const idToken = value.id_token
  if (typeof idToken !== 'string' || !idToken.trim()) {
    return null
  }
  const tenant = value.tenant
  if (
    !isJsonRecord(tenant) ||
    typeof tenant.organization_id !== 'string' ||
    typeof tenant.workspace_id !== 'string' ||
    !tenant.organization_id.trim() ||
    !tenant.workspace_id.trim()
  ) {
    return { kind: 'oidc-without-tenant' }
  }
  const expiresAt = value.id_token_expires_at
  return {
    kind: 'oidc',
    session: {
      idToken,
      idTokenExpiresAt:
        typeof expiresAt === 'number' && Number.isFinite(expiresAt) ? expiresAt : null,
      organizationId: tenant.organization_id,
      workspaceId: tenant.workspace_id
    }
  }
}

async function readKeyringOidc(): Promise<MistralVibeCredential | null> {
  // macOS: the item's ACL trusts only Vibe's Python, so reading it would prompt on every poll.
  if (process.platform === 'darwin') {
    return (await readMacOSKeychain(OIDC_SERVICE, OIDC_ENTRY, true))
      ? { kind: 'oidc-unreadable' }
      : null
  }
  const raw = await readKeyring(OIDC_SERVICE, OIDC_ENTRY)
  return raw ? parseMistralVibeOidcTokens(raw) : null
}

/** Mirror Vibe's precedence: process env, then VIBE_HOME/.env, then the keyring; OIDC sign-in last. */
export async function readMistralVibeCredential(
  env: NodeJS.ProcessEnv = process.env
): Promise<MistralVibeCredentialRead> {
  const envKey = env[API_KEY_ENV]?.trim()
  if (envKey) {
    return { status: 'ok', credential: { kind: 'api-key', apiKey: envKey, source: 'env' } }
  }
  const dotenvKey = await readDotenvApiKey(getMistralVibeHome(env))
  if (dotenvKey) {
    return { status: 'ok', credential: { kind: 'api-key', apiKey: dotenvKey, source: 'dotenv' } }
  }
  try {
    const keyringKey = await readKeyringApiKey()
    if (keyringKey) {
      return {
        status: 'ok',
        credential: { kind: 'api-key', apiKey: keyringKey, source: 'keyring' }
      }
    }
    const oidc = await readKeyringOidc()
    return oidc ? { status: 'ok', credential: oidc } : { status: 'missing' }
  } catch {
    // A process error can include the keyring's output.
    return { status: 'error' }
  }
}
