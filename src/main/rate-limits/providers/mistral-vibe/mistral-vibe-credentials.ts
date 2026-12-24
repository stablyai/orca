import { readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { parseEnv } from 'node:util'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { expandLeadingHomePath } from '../../../filesystem/home-path-expansion'
import { readMacOSKeychain, readMistralVibeKeyring } from './mistral-vibe-keyring'
import { isPlainRecord } from '../../../../shared/validation/plain-record'

// Vibe stores secrets with Python keyring: API keys under (service, env var name), its OIDC sign-in in its own slot.
const API_KEY_ENV = 'MISTRAL_API_KEY'
const API_KEY_SERVICES = ['ai.mistral.vibe', 'vibe'] as const
const OIDC_SERVICE = 'ai.mistral.vibe.oidc'
const OIDC_ENTRY = 'cli-oidc:v1:tokens'
// Mistral keys are opaque alphanumerics; Windows reads cannot check the entry's user, so shape gates it.
const API_KEY_SHAPE = /^[A-Za-z0-9_-]{20,200}$/
// Re-probe cached keyring misses on a slow cadence so keyring-only sign-ins are picked up automatically.
const KEYRING_MISS_TTL_MS = 10 * 60 * 1000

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

export type ReadMistralVibeCredentialOptions = {
  env?: NodeJS.ProcessEnv
  /** Bypass missing-home gating and cached keyring misses (e.g. explicit user refresh). */
  force?: boolean
  signal?: AbortSignal
}

type KeyringProbeCacheEntry =
  | { kind: 'confirmed' }
  | { kind: 'missing'; fingerprint: string | null; cachedAt: number; wasConfirmed: boolean }

// Avoid spawning keyring subprocesses on every automatic poll when Mistral Vibe is unconfigured.
let keyringProbeCache: { home: string; entry: KeyringProbeCacheEntry } | null = null
let keyringProbeGeneration = 0

export function getMistralVibeHome(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.VIBE_HOME?.trim()
  if (!override) {
    return join(homedir(), '.vibe')
  }
  // Why: Vibe expands `~` and relative homes itself, but its app server starts in another cwd.
  const expanded = expandLeadingHomePath(override, homedir())
  return isAbsolute(expanded) ? expanded : resolve(expanded)
}

export function parseMistralApiKeyFromDotenv(raw: string): string | null {
  return parseEnv(raw)[API_KEY_ENV]?.trim() || null
}

async function readVibeHomeFingerprint(home: string): Promise<string | null> {
  let homeStat: Awaited<ReturnType<typeof stat>>
  try {
    homeStat = await stat(home)
  } catch (error) {
    return isDefinitiveAbsence(error) ? null : 'unreadable'
  }
  if (!homeStat.isDirectory()) {
    return null
  }
  try {
    const configStat = await stat(join(home, 'config.toml'))
    return `${homeStat.mtimeMs}|${configStat.mtimeMs}:${configStat.size}`
  } catch (error) {
    return `${homeStat.mtimeMs}|${isDefinitiveAbsence(error) ? 'missing' : 'unreadable'}`
  }
}

async function readDotenvApiKey(home: string): Promise<string | null> {
  try {
    return parseMistralApiKeyFromDotenv(await readFile(join(home, '.env'), 'utf-8'))
  } catch {
    return null
  }
}

/** Parse Vibe's stored OIDC token slot without exposing anything beyond what a usage read needs. */
export function parseMistralVibeOidcTokens(raw: string): MistralVibeCredential | null {
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isPlainRecord(value)) {
    return null
  }
  const idToken = value.id_token
  if (typeof idToken !== 'string' || !idToken.trim()) {
    return null
  }
  const tenant = value.tenant
  if (
    !isPlainRecord(tenant) ||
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

type KeyringCredentialProbe =
  | { kind: 'aborted' }
  | { kind: 'tool-missing' }
  | { kind: 'settled'; result: Extract<MistralVibeCredentialRead, { status: 'ok' | 'missing' }> }

async function readKeyringCredential(signal?: AbortSignal): Promise<KeyringCredentialProbe> {
  for (const service of API_KEY_SERVICES) {
    const lookup = await readMistralVibeKeyring(service, API_KEY_ENV, signal)
    if (lookup.status === 'aborted') {
      return { kind: 'aborted' }
    }
    if (lookup.status === 'tool-missing') {
      return { kind: 'tool-missing' }
    }
    if (lookup.status === 'found') {
      const value = lookup.value.trim()
      if (value && API_KEY_SHAPE.test(value)) {
        return {
          kind: 'settled',
          result: {
            status: 'ok',
            credential: { kind: 'api-key', apiKey: value, source: 'keyring' }
          }
        }
      }
    }
  }
  // macOS: the item's ACL trusts only Vibe's Python, so reading it would prompt on every poll.
  if (process.platform === 'darwin') {
    const lookup = await readMacOSKeychain(OIDC_SERVICE, OIDC_ENTRY, true, signal)
    if (lookup.status === 'aborted') {
      return { kind: 'aborted' }
    }
    return {
      kind: 'settled',
      result:
        lookup.status === 'found'
          ? { status: 'ok', credential: { kind: 'oidc-unreadable' } }
          : { status: 'missing' }
    }
  }
  const lookup = await readMistralVibeKeyring(OIDC_SERVICE, OIDC_ENTRY, signal)
  if (lookup.status === 'aborted') {
    return { kind: 'aborted' }
  }
  if (lookup.status === 'tool-missing') {
    return { kind: 'tool-missing' }
  }
  if (lookup.status === 'found') {
    const oidc = parseMistralVibeOidcTokens(lookup.value)
    if (oidc) {
      return { kind: 'settled', result: { status: 'ok', credential: oidc } }
    }
  }
  return { kind: 'settled', result: { status: 'missing' } }
}

/** Mirror Vibe's precedence: process env, then VIBE_HOME/.env, then the keyring; OIDC sign-in last. */
export async function readMistralVibeCredential(
  options: ReadMistralVibeCredentialOptions = {}
): Promise<MistralVibeCredentialRead> {
  const env = options.env ?? process.env
  const force = options.force === true
  const signal = options.signal
  if (signal?.aborted) {
    return { status: 'error' }
  }
  const envKey = env[API_KEY_ENV]?.trim()
  if (envKey) {
    return { status: 'ok', credential: { kind: 'api-key', apiKey: envKey, source: 'env' } }
  }
  const home = getMistralVibeHome(env)
  const dotenvKey = await readDotenvApiKey(home)
  if (dotenvKey) {
    return { status: 'ok', credential: { kind: 'api-key', apiKey: dotenvKey, source: 'dotenv' } }
  }
  if (signal?.aborted) {
    return { status: 'error' }
  }
  const homeFingerprint = await readVibeHomeFingerprint(home)
  const cached = keyringProbeCache?.home === home ? keyringProbeCache.entry : null
  const wasConfirmed =
    cached?.kind === 'confirmed' || (cached?.kind === 'missing' && cached.wasConfirmed)
  if (!force) {
    if (homeFingerprint === null && !wasConfirmed) {
      return { status: 'missing' }
    }
    if (cached?.kind === 'missing' && cached.fingerprint === homeFingerprint) {
      const elapsed = Date.now() - cached.cachedAt
      if (elapsed >= 0 && elapsed < KEYRING_MISS_TTL_MS) {
        return { status: 'missing' }
      }
    }
  }
  const generation = ++keyringProbeGeneration
  let probe: KeyringCredentialProbe
  try {
    probe = await readKeyringCredential(signal)
  } catch {
    // A process error can include the keyring's output; never cache transient failures or clear confirmed state.
    return { status: 'error' }
  }
  if (probe.kind === 'aborted' || signal?.aborted) {
    return { status: 'error' }
  }
  if (probe.kind === 'tool-missing') {
    // Missing secret-tool is lookup unavailability, not proof of sign-out; avoid overwriting confirmed state.
    return { status: 'missing' }
  }
  if (generation === keyringProbeGeneration) {
    keyringProbeCache = {
      home,
      entry:
        probe.result.status === 'ok'
          ? { kind: 'confirmed' }
          : {
              kind: 'missing',
              fingerprint: homeFingerprint,
              cachedAt: Date.now(),
              wasConfirmed
            }
    }
  }
  return probe.result
}
