// Whether agy on its own home is configured to authenticate without a Google OAuth token:
// an LLM gateway (env, ~/.gemini/config/config.json, or MDM admin_settings.json), a custom
// modelProvider/auth type in settings.json, or Application Default Credentials (AGY_ADC_AUTH).

import { createHash } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { join, win32 } from 'node:path'
import {
  FileTooLargeError,
  openLocalRegularFile,
  readLocalFileBounded
} from '../filesystem/local-file-io/local-regular-file-read'
import { ANTIGRAVITY_SETTINGS_MAX_BYTES } from './antigravity-cli-settings'
import { antigravityUserHome } from './antigravity-chat-user-skills'
import { envSelectsAgyAdcAuth, envValue } from './antigravity-chat-credential'

type AuthFileSummary = {
  nonGoogleSettings: boolean
  gatewayEnabled: boolean | null
  gatewayHasUrl: boolean
  unusable: boolean
}
type CachedAuthFile = { statKey: string; summary: AuthFileSummary }

const EMPTY_SUMMARY: AuthFileSummary = {
  nonGoogleSettings: false,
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

const readField = (record: Record<string, unknown>, key: string): unknown => {
  if (key in record) {
    return record[key]
  }
  const lower = key.toLowerCase()
  return Object.entries(record).find(([candidate]) => candidate.toLowerCase() === lower)?.[1]
}

const isMissingCode = (error: unknown): boolean => {
  const code = error instanceof Error && 'code' in error ? error.code : undefined
  return code === 'ENOENT' || code === 'ENOTDIR'
}

const statIdentity = (s: { size: bigint; mtimeNs: bigint; ctimeNs: bigint; ino: bigint }): string =>
  `${s.size}:${s.mtimeNs}:${s.ctimeNs}:${s.ino}`

function parseAuthSummary(parsed: Record<string, unknown>): AuthFileSummary {
  const provider = readField(parsed, 'modelProvider')
  const auth = readField(parsed, 'auth')
  const rawType = isJsonObject(auth) ? readField(auth, 'type') : undefined
  const type = typeof rawType === 'string' ? rawType.trim() : ''
  const nonGoogleSettings =
    (typeof provider === 'string' ? provider.trim().length > 0 : Boolean(provider)) ||
    (type.length > 0 && type !== 'oauth-personal' && type !== 'oauth-business')

  const gateway = readField(parsed, 'gateway')
  if (!isJsonObject(gateway)) {
    return { nonGoogleSettings, gatewayEnabled: null, gatewayHasUrl: false, unusable: false }
  }
  const enabled = readField(gateway, 'enabled')
  const url = readField(gateway, 'url')
  const baseUrl = readField(gateway, 'baseUrl')
  const gatewayHasUrl =
    (typeof url === 'string' && url.trim().length > 0) ||
    (typeof baseUrl === 'string' && baseUrl.trim().length > 0)
  return {
    nonGoogleSettings,
    gatewayEnabled: typeof enabled === 'boolean' ? enabled : null,
    gatewayHasUrl,
    unusable: false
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
  let text: string
  try {
    statKey = statIdentity(await opened.handle.stat({ bigint: true }))
    if (opened.stats.size > ANTIGRAVITY_SETTINGS_MAX_BYTES) {
      return { statKey, summary: UNUSABLE_SUMMARY }
    }
    const buffer = await readLocalFileBounded(
      opened.handle,
      ANTIGRAVITY_SETTINGS_MAX_BYTES,
      opened.stats.size
    )
    text = buffer.toString('utf8').replace(/^\uFEFF/, '')
  } catch (error) {
    return {
      statKey: error instanceof FileTooLargeError ? statKey : 'io-error',
      summary: UNUSABLE_SUMMARY
    }
  } finally {
    await opened.handle.close().catch(() => undefined)
  }
  try {
    const parsed: unknown = JSON.parse(text)
    return {
      statKey,
      summary: isJsonObject(parsed) ? parseAuthSummary(parsed) : UNUSABLE_SUMMARY
    }
  } catch {
    return { statKey, summary: UNUSABLE_SUMMARY }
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
  if (stats === 'missing') {
    parsedConfigCache.delete(filePath)
    return { statKey: 'missing', summary: EMPTY_SUMMARY }
  }
  if (stats === 'io-error' || !stats.isFile()) {
    parsedConfigCache.delete(filePath)
    return { statKey: 'io-error', summary: UNUSABLE_SUMMARY }
  }
  const statKey = statIdentity(stats)
  const cached = parsedConfigCache.get(filePath)
  if (cached?.statKey === statKey) {
    return cached
  }
  const flightKey = `${filePath}\u0000${statKey}`
  const pending = inFlightConfigReads.get(flightKey)
  if (pending) {
    return pending
  }
  const read = readBoundedAuthSummary(filePath)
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

const agyUserSettingsPath = (homePath: string): string =>
  join(homePath, '.gemini', 'antigravity-cli', 'settings.json')

const agyUserConfigPath = (homePath: string): string =>
  join(homePath, '.gemini', 'config', 'config.json')

export function agyAdminSettingsPath(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform
): string {
  if (platform === 'darwin') {
    return '/Library/Application Support/Antigravity/admin_settings.json'
  }
  if (platform === 'win32') {
    const programData = envValue(env, 'ProgramData', 'win32')?.trim() || 'C:\\ProgramData'
    return win32.join(programData, 'Antigravity', 'admin_settings.json')
  }
  return '/etc/antigravity/admin_settings.json'
}

export async function agyAdminSettingsUsesGateway(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform,
  pathOverride?: string
): Promise<boolean> {
  const { summary } = await readCachedAuthFile(pathOverride ?? agyAdminSettingsPath(env, platform))
  return summary.gatewayEnabled !== false && summary.gatewayHasUrl
}

export async function agySettingsUseNonGoogleAuth(homePath: string): Promise<boolean> {
  return (await readCachedAuthFile(agyUserSettingsPath(homePath))).summary.nonGoogleSettings
}

export async function agyUserConfigUsesGateway(homePath: string): Promise<boolean> {
  const { summary } = await readCachedAuthFile(agyUserConfigPath(homePath))
  return summary.gatewayEnabled !== false && summary.gatewayHasUrl
}

/** Fail closed on unreadable/malformed gateway configs so chat naming never falls back to Google. */
export async function agyHomeMayUseFileGateway(
  homePath: string,
  env: Readonly<Record<string, string | undefined>>,
  options?: { platform?: NodeJS.Platform; adminSettingsPath?: string }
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

/** Whether agy on its own home may authenticate without a Google OAuth token, so sign-in checks
 *  should ask `agy acp` `session/list` instead of short-circuiting to `signedOut`. */
export async function agyHomeCanAuthWithoutGoogleLogin(
  homePath: string,
  childEnv: Readonly<Record<string, string | undefined>>,
  options?: { platform?: NodeJS.Platform; adminSettingsPath?: string }
): Promise<boolean> {
  const platform = options?.platform ?? process.platform
  if (
    envValue(childEnv, 'AGY_LLM_GATEWAY_URL', platform)?.trim() ||
    envSelectsAgyAdcAuth(childEnv, platform)
  ) {
    return true
  }
  const [settingsFile, userConfigFile, adminFile] = await Promise.all([
    readCachedAuthFile(agyUserSettingsPath(homePath)),
    readCachedAuthFile(agyUserConfigPath(homePath)),
    readCachedAuthFile(options?.adminSettingsPath ?? agyAdminSettingsPath(childEnv, platform))
  ])
  return (
    settingsFile.summary.nonGoogleSettings ||
    resolveEffectiveGatewayActive(adminFile.summary, userConfigFile.summary)
  )
}

/** Secret-free digest of the env vars that can authenticate or route agy on its own home. */
export function agyAuthEnvironmentFingerprint(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform
): string {
  const parts = [
    antigravityUserHome(env, platform),
    envValue(env, 'AGY_LLM_GATEWAY_URL', platform)?.trim() ?? '',
    envValue(env, 'AGY_LLM_GATEWAY_API_KEY', platform)?.trim() ?? '',
    envValue(env, 'AGY_LLM_GATEWAY_HEADERS', platform)?.trim() ?? '',
    envSelectsAgyAdcAuth(env, platform) ? '1' : '0',
    envValue(env, 'GOOGLE_APPLICATION_CREDENTIALS', platform)?.trim() ?? '',
    envValue(env, 'GEMINI_API_KEY', platform)?.trim() ?? '',
    envValue(env, 'GOOGLE_GEMINI_BASE_URL', platform)?.trim() ?? ''
  ]
  return createHash('sha256').update(parts.join('\u0000')).digest('hex')
}

/** Secret-free digest of auth env vars and on-disk auth/gateway config identities. */
export async function agyAuthProbeConfigFingerprint(
  homePath: string,
  env: Readonly<Record<string, string | undefined>>,
  options?: { platform?: NodeJS.Platform; adminSettingsPath?: string }
): Promise<string> {
  const platform = options?.platform ?? process.platform
  const envDigest = agyAuthEnvironmentFingerprint(env, platform)
  const [settingsStat, userConfigStat, adminStat] = await Promise.all(
    [
      agyUserSettingsPath(homePath),
      agyUserConfigPath(homePath),
      options?.adminSettingsPath ?? agyAdminSettingsPath(env, platform)
    ].map((filePath) =>
      stat(filePath, { bigint: true }).then(
        (s) => (s.isFile() ? statIdentity(s) : 'missing'),
        () => 'missing'
      )
    )
  )
  return `${envDigest}\u0000${settingsStat}\u0000${userConfigStat}\u0000${adminStat}`
}
