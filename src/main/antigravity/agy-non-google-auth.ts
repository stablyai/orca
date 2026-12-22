// Whether agy on its own home is configured to authenticate without a Google OAuth token:
// an LLM gateway (env, ~/.gemini/config/config.json, or MDM admin_settings.json), a custom
// modelProvider/auth type in settings.json, or Application Default Credentials (AGY_ADC_AUTH).

import assert from 'node:assert/strict'
import { BoundedMap } from '../../shared/collections/bounded-map'
import { createHash } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { join, win32 } from 'node:path'
import {
  openLocalRegularFile,
  readLocalFileBounded
} from '../filesystem/local-file-io/local-regular-file-read'
import { parseJsonWithoutByteOrderMark } from '../../shared/text/byte-order-mark'
import { ANTIGRAVITY_SETTINGS_MAX_BYTES } from './antigravity-cli-settings'
import { antigravityUserHome } from './antigravity-chat-user-skills'
import { envSelectsAgyAdcAuth, envValue } from './antigravity-chat-credential'

type AuthFileSummary = {
  nonGoogleSettings: boolean
  gatewayAuthType: boolean
  gatewayEnabled: boolean | null
  gatewayHasUrl: boolean
  unusable: boolean
}
type CachedAuthFile = { statKey: string; summary: AuthFileSummary; oversized?: boolean }

const EMPTY_SUMMARY: AuthFileSummary = {
  nonGoogleSettings: false,
  gatewayAuthType: false,
  gatewayEnabled: null,
  gatewayHasUrl: false,
  unusable: false
}
const UNUSABLE_SUMMARY: AuthFileSummary = { ...EMPTY_SUMMARY, unusable: true }
const MAX_CONFIG_CACHE_ENTRIES = 32

const parsedConfigCache = new Map<string, CachedAuthFile>()
const inFlightConfigReads = new Map<string, Promise<CachedAuthFile>>()

const isJsonObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const readField = (record: Record<string, unknown>, key: string): unknown =>
  key in record
    ? record[key]
    : Object.entries(record).find(([name]) => name.toLowerCase() === key.toLowerCase())?.[1]

const isMissingCode = (error: unknown): boolean =>
  error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')

const statIdentity = (s: Record<'dev' | 'ino' | 'size' | 'mtimeNs' | 'ctimeNs', bigint>): string =>
  `${s.dev}:${s.size}:${s.mtimeNs}:${s.ctimeNs}:${s.ino}`

const isNonEmptyString = (value: unknown): boolean =>
  typeof value === 'string' && value.trim().length > 0

function parseAuthSummary(parsed: Record<string, unknown>): AuthFileSummary {
  const provider = readField(parsed, 'modelProvider')
  const auth = readField(parsed, 'auth')
  const rawType = isJsonObject(auth) ? readField(auth, 'type') : undefined
  const type = typeof rawType === 'string' ? rawType.trim() : ''
  const gateway = readField(parsed, 'gateway')
  const enabled = isJsonObject(gateway) ? readField(gateway, 'enabled') : undefined
  return {
    nonGoogleSettings:
      (typeof provider === 'string' ? provider.trim().length > 0 : Boolean(provider)) ||
      (type.length > 0 && type !== 'oauth-personal' && type !== 'oauth-business'),
    gatewayAuthType: type.toLowerCase() === 'gateway',
    gatewayEnabled: typeof enabled === 'boolean' ? enabled : null,
    gatewayHasUrl:
      isJsonObject(gateway) &&
      (isNonEmptyString(readField(gateway, 'url')) ||
        isNonEmptyString(readField(gateway, 'baseUrl'))),
    unusable: false
  }
}

function parseAuthSummaryBuffer(bytes: Buffer): AuthFileSummary {
  try {
    const parsed: unknown = parseJsonWithoutByteOrderMark(bytes.toString('utf8'))
    return isJsonObject(parsed) ? parseAuthSummary(parsed) : UNUSABLE_SUMMARY
  } catch {
    return UNUSABLE_SUMMARY
  }
}

async function readBoundedAuthSummary(filePath: string): Promise<CachedAuthFile> {
  const opened = await openLocalRegularFile(filePath).catch((error: unknown) =>
    isMissingCode(error) ? ('missing' as const) : ('io-error' as const)
  )
  if (opened === 'missing') {
    return { statKey: 'missing', summary: EMPTY_SUMMARY }
  }
  if (opened === 'io-error') {
    return { statKey: 'io-error', summary: UNUSABLE_SUMMARY }
  }
  let statKey = 'io-error'
  try {
    statKey = statIdentity(await opened.handle.stat({ bigint: true }))
    const buffer = await readLocalFileBounded(
      opened.handle,
      ANTIGRAVITY_SETTINGS_MAX_BYTES,
      opened.stats.size
    )
    assert(statKey === statIdentity(await opened.handle.stat({ bigint: true })))
    return { statKey, summary: parseAuthSummaryBuffer(buffer) }
  } finally {
    await opened.handle.close().catch(() => undefined)
  }
}

function cacheAuthFile(filePath: string, entry: CachedAuthFile): void {
  if (!parsedConfigCache.has(filePath) && parsedConfigCache.size >= MAX_CONFIG_CACHE_ENTRIES) {
    const oldest = parsedConfigCache.keys().next().value
    if (oldest !== undefined) {
      parsedConfigCache.delete(oldest)
    }
  }
  parsedConfigCache.set(filePath, entry)
}

async function readCachedAuthFile(filePath: string): Promise<CachedAuthFile> {
  const stats = await stat(filePath, { bigint: true }).catch((error: unknown) =>
    isMissingCode(error) ? ('missing' as const) : ('io-error' as const)
  )
  if (stats === 'missing' || stats === 'io-error' || !stats.isFile()) {
    parsedConfigCache.delete(filePath)
    return stats === 'missing'
      ? { statKey: 'missing', summary: EMPTY_SUMMARY }
      : { statKey: 'io-error', summary: UNUSABLE_SUMMARY }
  }
  const statKey = statIdentity(stats)
  const cached = parsedConfigCache.get(filePath)
  if (cached?.statKey === statKey) {
    return cached
  }
  if (stats.size > ANTIGRAVITY_SETTINGS_MAX_BYTES) {
    const entry = { statKey, summary: UNUSABLE_SUMMARY, oversized: true }
    cacheAuthFile(filePath, entry)
    return entry
  }
  const flightKey = `${filePath}\u0000${statKey}`
  const pending = inFlightConfigReads.get(flightKey)
  if (pending) {
    return pending
  }
  const read = readBoundedAuthSummary(filePath)
    .catch(() => ({ statKey: 'io-error', summary: UNUSABLE_SUMMARY }))
    .then((entry): CachedAuthFile => {
      if (entry.statKey === 'missing') {
        parsedConfigCache.delete(filePath)
      } else if (entry.statKey !== 'io-error') {
        cacheAuthFile(filePath, entry)
      }
      return entry
    })
    .finally(() => {
      if (inFlightConfigReads.get(flightKey) === read) {
        inFlightConfigReads.delete(flightKey)
      }
    })
  inFlightConfigReads.set(flightKey, read)
  return read
}

const resolveEffectiveGatewayActive = (admin: AuthFileSummary, user: AuthFileSummary): boolean =>
  (admin.gatewayEnabled ?? user.gatewayEnabled ?? true) !== false &&
  (admin.gatewayHasUrl || user.gatewayHasUrl)

export const agyUserSettingsPath = (homePath: string): string =>
  join(homePath, '.gemini', 'antigravity-cli', 'settings.json')

export const agyUserConfigPath = (homePath: string): string =>
  join(homePath, '.gemini', 'config', 'config.json')

type EnvMap = Readonly<Record<string, string | undefined>>
type AgyAuthProbeOptions = { platform?: NodeJS.Platform; adminSettingsPath?: string }

export function agyAdminSettingsPath(
  env: EnvMap,
  platform: NodeJS.Platform = process.platform
): string {
  if (platform === 'darwin') {
    return '/Library/Application Support/Antigravity/admin_settings.json'
  }
  return platform === 'win32'
    ? win32.join(
        envValue(env, 'ProgramData', 'win32')?.trim() || 'C:\\ProgramData',
        'Antigravity',
        'admin_settings.json'
      )
    : '/etc/antigravity/admin_settings.json'
}

const staged = new BoundedMap<string, AuthFileSummary>({ maxEntries: MAX_CONFIG_CACHE_ENTRIES })
export async function stagedNonGoogle(env: EnvMap, settings: Buffer | void, config?: Buffer) {
  const admin = await readCachedAuthFile(agyAdminSettingsPath(env))
  assert(!admin.oversized && admin.statKey !== 'io-error', 'Cannot read admin policy')
  const [login, user] = [settings, config].map((bytes) => {
    const key = bytes ? createHash('sha256').update(bytes).digest('hex') : ''
    if (bytes && !staged.has(key)) {
      staged.set(key, parseAuthSummaryBuffer(bytes))
    }
    return key ? staged.peek(key)! : EMPTY_SUMMARY
  })
  return login.nonGoogleSettings || resolveEffectiveGatewayActive(admin.summary, user)
}
const isGatewaySummaryActive = (summary: AuthFileSummary): boolean =>
  summary.gatewayEnabled !== false && summary.gatewayHasUrl

export const agyAdminSettingsUsesGateway = async (
  env: EnvMap,
  platform: NodeJS.Platform = process.platform,
  pathOverride?: string
): Promise<boolean> =>
  isGatewaySummaryActive(
    (await readCachedAuthFile(pathOverride ?? agyAdminSettingsPath(env, platform))).summary
  )

export const agySettingsUseNonGoogleAuth = async (homePath: string): Promise<boolean> =>
  (await readCachedAuthFile(agyUserSettingsPath(homePath))).summary.nonGoogleSettings

/** Classifies raw settings.json bytes so callers can classify and copy the exact same snapshot. */
export function classifyAgySettingsBytes(bytes: Buffer): 'google' | 'nonGoogle' | 'unusable' {
  const summary = parseAuthSummaryBuffer(bytes)
  return summary.unusable ? 'unusable' : summary.nonGoogleSettings ? 'nonGoogle' : 'google'
}

export const agyUserConfigUsesGateway = async (homePath: string): Promise<boolean> =>
  isGatewaySummaryActive((await readCachedAuthFile(agyUserConfigPath(homePath))).summary)

/** Fail closed on unreadable/malformed gateway configs so chat naming never falls back to Google. */
export async function agyHomeMayUseFileGateway(
  homePath: string,
  env: EnvMap,
  options?: AgyAuthProbeOptions
): Promise<boolean> {
  const platform = options?.platform ?? process.platform
  const [userConfigFile, adminFile] = await Promise.all([
    readCachedAuthFile(agyUserConfigPath(homePath)),
    readCachedAuthFile(options?.adminSettingsPath ?? agyAdminSettingsPath(env, platform))
  ])
  return (
    userConfigFile.summary.unusable ||
    adminFile.summary.unusable ||
    resolveEffectiveGatewayActive(adminFile.summary, userConfigFile.summary) ||
    resolveEffectiveGatewayActive(adminFile.summary, EMPTY_SUMMARY)
  )
}

export const agyHomeAuthFilePaths = (
  homePath: string,
  env: EnvMap,
  options?: AgyAuthProbeOptions
): [string, string, string] => [
  agyUserSettingsPath(homePath),
  agyUserConfigPath(homePath),
  options?.adminSettingsPath ?? agyAdminSettingsPath(env, options?.platform ?? process.platform)
]

const readHomeAuthMode = async (
  homePath: string,
  childEnv: EnvMap,
  mode: 'gateway' | 'anyNonGoogle',
  options?: AgyAuthProbeOptions
): Promise<boolean> => {
  const platform = options?.platform ?? process.platform
  if (
    envValue(childEnv, 'AGY_LLM_GATEWAY_URL', platform)?.trim() ||
    (mode === 'anyNonGoogle' && envSelectsAgyAdcAuth(childEnv, platform))
  ) {
    return true
  }
  const paths = agyHomeAuthFilePaths(homePath, childEnv, options)
  const [settingsFile, userConfigFile, adminFile] = await Promise.all(paths.map(readCachedAuthFile))
  if (resolveEffectiveGatewayActive(adminFile.summary, userConfigFile.summary)) {
    return true
  }
  return mode === 'anyNonGoogle'
    ? settingsFile.summary.nonGoogleSettings
    : settingsFile.summary.gatewayAuthType ||
        (settingsFile.summary.nonGoogleSettings &&
          Boolean(envValue(childEnv, 'GOOGLE_GEMINI_BASE_URL', platform)?.trim()))
}

/** Whether agy on its own home has explicit gateway routing configured (not direct Google API key). */
export const agyHomeUsesGateway = (
  homePath: string,
  childEnv: EnvMap,
  options?: AgyAuthProbeOptions
): Promise<boolean> => readHomeAuthMode(homePath, childEnv, 'gateway', options)

/** Whether agy on its own home may authenticate without a Google OAuth token, so sign-in checks
 *  should ask `agy acp` `session/list` instead of short-circuiting to `signedOut`. */
export const agyHomeCanAuthWithoutGoogleLogin = (
  homePath: string,
  childEnv: EnvMap,
  options?: AgyAuthProbeOptions
): Promise<boolean> => readHomeAuthMode(homePath, childEnv, 'anyNonGoogle', options)

const ENV_FINGERPRINT_KEYS = [
  'AGY_LLM_GATEWAY_URL',
  'AGY_LLM_GATEWAY_API_KEY',
  'AGY_LLM_GATEWAY_HEADERS',
  'GOOGLE_APPLICATION_CREDENTIALS',
  'GEMINI_API_KEY',
  'GOOGLE_GEMINI_BASE_URL',
  'AGY_UNIFIED_LOGIN'
] as const

/** Secret-free digest of the env vars that can authenticate or route agy on its own home. */
export function agyAuthEnvironmentFingerprint(
  env: EnvMap,
  platform: NodeJS.Platform = process.platform
): string {
  const parts = [
    antigravityUserHome(env, platform),
    envSelectsAgyAdcAuth(env, platform) ? '1' : '0',
    ...ENV_FINGERPRINT_KEYS.map((key) => envValue(env, key, platform)?.trim() ?? '')
  ]
  return createHash('sha256').update(parts.join('\u0000')).digest('hex')
}

/** Secret-free digest of auth env vars and on-disk auth/gateway config identities. */
export async function agyAuthProbeConfigFingerprint(
  homePath: string,
  env: EnvMap,
  options?: AgyAuthProbeOptions
): Promise<string> {
  const envDigest = agyAuthEnvironmentFingerprint(env, options?.platform ?? process.platform)
  const stats = await Promise.all(
    agyHomeAuthFilePaths(homePath, env, options).map((filePath) =>
      stat(filePath, { bigint: true }).then(
        (s) => (s.isFile() ? statIdentity(s) : 'missing'),
        () => 'missing'
      )
    )
  )
  return `${envDigest}\u0000${stats.join('\u0000')}`
}
