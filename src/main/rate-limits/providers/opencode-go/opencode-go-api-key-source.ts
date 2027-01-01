import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  compareOpenCodeClaimPriority,
  listOpenCodeDatabases
} from '../../../opencode-usage/opencode-database-discovery'
import { isWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { resolveOpenCodeDataDirectory } from '../../../opencode/accounts/opencode-data-directory'
import { readOpenCodeGoCredential } from '../../../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import type { OpenCodeConsoleLogin } from '../../../foreign-sqlite-readers/opencode-go-credential-result'
import { getManagedDataAccountService } from '../../../managed-data-accounts/service'
import { resolveLoginShellEnvironment } from '../../../shell-environment/login-shell-environment'
import {
  detectOpenCodeCredentialBackend,
  type OpenCodeAgentEnabled,
  type OpenCodeCredentialBackend
} from '../../../opencode/accounts/opencode-credential-backend'
import { isPlainRecord } from '../../../../shared/validation/plain-record'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { parseJsonWithoutByteOrderMark } from '#shared/text/byte-order-mark'

const OPENCODE_GO_INTEGRATION_ID = 'opencode-go'
// models.dev shares this variable between OpenCode and Go.
const OPENCODE_API_KEY_ENV = 'OPENCODE_API_KEY'
const AUTH_FILE_NAME = 'auth.json'
const MAX_AUTH_FILE_BYTES = 1_000_000

/** Nonsecret source label, safe to log. */
export type OpenCodeGoApiKeyTier =
  | 'settings'
  | 'environment'
  | 'opencode-auth-content'
  | 'opencode-auth-file'
  | 'opencode-credential-database'

type OpenCodeGoStoredKey = { key: string; tier: OpenCodeGoApiKeyTier }

export type OpenCodeGoApiKeyResolution =
  /** alternate, then consoleLogin: tried when the key is rejected or has no Go. */
  | {
      status: 'found'
      key: string
      tier: OpenCodeGoApiKeyTier
      alternate?: OpenCodeGoStoredKey
      consoleLogin?: OpenCodeConsoleLogin
    }
  /** Console sign-in usage is scoped to its org, when it names one. */
  | ({ status: 'found'; tier: 'opencode-console-login' } & OpenCodeConsoleLogin)
  | { status: 'missing' }
  /** A credential database failed to read while OPENCODE_API_KEY was set. */
  | { status: 'credential-database-unreadable' }

export type OpenCodeCredentialDatabaseGoKeyRead =
  /** consoleLogin: the first OpenCode Console sign-in seen; callers try it after every Go key tier. */
  | { status: 'found'; key: string; consoleLogin?: OpenCodeConsoleLogin }
  | { status: 'missing' | 'unreadable'; consoleLogin?: OpenCodeConsoleLogin }

export function getOpenCodeAuthFilePath(
  environment: NodeJS.ProcessEnv = process.env,
  homeDirectory?: string
): string {
  return join(resolveOpenCodeDataDirectory(environment, homeDirectory), AUTH_FILE_NAME)
}

function keyFromCredentialRecord(value: unknown): string | null {
  if (!isPlainRecord(value) || value.type !== 'api') {
    return null
  }
  return trimmedKey(value.key)
}

function trimmedKey(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const trimmed = value.trim()
  return trimmed ? trimmed : null
}

function readOpenCodeInlineGoKey(environment: NodeJS.ProcessEnv): {
  configured: boolean
  key: string | null
} {
  const content = environment.OPENCODE_AUTH_CONTENT
  if (content) {
    try {
      const parsed: unknown = JSON.parse(content)
      return {
        configured: true,
        key: isPlainRecord(parsed)
          ? keyFromCredentialRecord(parsed[OPENCODE_GO_INTEGRATION_ID])
          : null
      }
    } catch {
      // V1 ignores invalid inline JSON and then reads auth.json.
    }
  }
  return { configured: false, key: null }
}

/** OpenCode 1.x /connect stores opencode-go as an api record with a key in auth.json. */
export async function readOpenCodeAuthFileGoKey(
  environment: NodeJS.ProcessEnv = process.env,
  homeDirectory?: string
): Promise<string | null> {
  try {
    const raw = await readFile(getOpenCodeAuthFilePath(environment, homeDirectory), 'utf-8')
    if (raw.length > MAX_AUTH_FILE_BYTES) {
      return null
    }
    const parsed = parseJsonWithoutByteOrderMark(raw)
    if (!isPlainRecord(parsed)) {
      return null
    }
    return keyFromCredentialRecord(parsed[OPENCODE_GO_INTEGRATION_ID])
  } catch {
    return null
  }
}

/** OpenCode 2 imports auth.json once, then /connect writes SQLite; fresh installs can have no legacy entry.
 * V1 can also populate the table, so only V2 execution authority may select it.
 * Distinguish absent keys from database discovery/open/query failures; reads run in the SQLite worker. */
export async function readOpenCodeCredentialDatabaseGoKey(
  environment: NodeJS.ProcessEnv = process.env
): Promise<OpenCodeCredentialDatabaseGoKeyRead> {
  let sawUnreadable = false
  let paths: string[]
  try {
    const listed = await listOpenCodeDatabases(
      undefined,
      (path, error) => {
        // UNC databases are never opened here, so their listing failure supplies no read evidence.
        if (!isWslUncPath(path) && !isDefinitiveAbsence(error)) {
          sawUnreadable = true
        }
      },
      undefined,
      environment
    )
    paths = [...listed].sort(compareOpenCodeClaimPriority)
  } catch {
    return { status: 'missing' }
  }
  let consoleLogin: OpenCodeConsoleLogin | undefined
  for (const path of paths) {
    // UNC database opens can hang past the reader deadline; leave other credential tiers available.
    if (isWslUncPath(path)) {
      continue
    }
    const read = await readOpenCodeGoCredential(path)
    if (read.status === 'found') {
      if (read.integration === 'opencode-go') {
        consoleLogin ??= read.consoleLogin
        return { status: 'found', key: read.key, ...(consoleLogin && { consoleLogin }) }
      }
      consoleLogin ??= { key: read.key, ...(read.orgId && { orgId: read.orgId }) }
    }
    // An unreadable/foreign/locked DB may hold a key; continue looking before declaring absence.
    sawUnreadable ||= read.status === 'unreadable'
  }
  return { status: sawUnreadable ? 'unreadable' : 'missing', ...(consoleLogin && { consoleLogin }) }
}

/** The key OpenCode 1.x would use. */
async function readOpenCodeV1GoKey(
  environment: NodeJS.ProcessEnv,
  inlineHidesAuthFile: boolean
): Promise<OpenCodeGoStoredKey | null> {
  const inline = readOpenCodeInlineGoKey(environment)
  if (inline.key) {
    return { key: inline.key, tier: 'opencode-auth-content' }
  }
  return inline.configured && inlineHidesAuthFile ? null : readAuthFileGoKey(environment)
}

async function readAuthFileGoKey(
  environment: NodeJS.ProcessEnv
): Promise<OpenCodeGoStoredKey | null> {
  const key = await readOpenCodeAuthFileGoKey(environment)
  return key ? { key, tier: 'opencode-auth-file' } : null
}

/** Settings wins; V1 uses inline/file auth, V2 prefers SQLite, and stored keys outrank the shared env key.
 * For a disabled CLI of unknown version, SQLite wins and a differing V1 or env key is the alternate.
 * Undetected backends may use only env; unreadable V2 databases withhold env because it may belong to Zen.
 * An OpenCode 2 Console sign-in comes last: it is often Zen-only and must not mask a working Go key. */
export async function resolveOpenCodeGoApiKey(input: {
  settingsOverride?: string
  environment?: NodeJS.ProcessEnv
  backend?: OpenCodeCredentialBackend
  isAgentEnabled?: OpenCodeAgentEnabled
  cwd?: string
}): Promise<OpenCodeGoApiKeyResolution> {
  const override = trimmedKey(input.settingsOverride)
  if (override) {
    return { status: 'found', key: override, tier: 'settings' }
  }
  const environment = input.environment ?? { ...process.env }
  if (!input.environment) {
    const accounts = getManagedDataAccountService()
    accounts.restoreOriginalEnvironment(environment)
    Object.assign(environment, accounts.launchEnvironment('opencode'))
    // Cache-only: rc-file exports of Finder/service-started hosts live only in the login-shell capture.
    if (!trimmedKey(environment[OPENCODE_API_KEY_ENV])) {
      const shellKey = trimmedKey(
        (await resolveLoginShellEnvironment({ cachedOnly: true }))[OPENCODE_API_KEY_ENV]
      )
      if (shellKey) {
        environment[OPENCODE_API_KEY_ENV] = shellKey
      }
    }
  }
  const detected = input.backend
    ? { backend: input.backend, source: 'enabled-cli' }
    : await detectOpenCodeCredentialBackend(environment, input.cwd, input.isAgentEnabled)
  const backend = detected?.backend
  const versionUnknown = detected?.source === 'disabled-cli'
  const fromEnvironment = trimmedKey(environment[OPENCODE_API_KEY_ENV])
  let databaseUnreadable = false
  let consoleLogin: OpenCodeConsoleLogin | undefined
  if (backend === 'v2') {
    const fromDatabase = await readOpenCodeCredentialDatabaseGoKey(environment)
    if (fromDatabase.status === 'found') {
      // OpenCode 2 imports auth.json once, so 1.x may since use a newer key or only the env key.
      const environmentKey: OpenCodeGoStoredKey | null = fromEnvironment
        ? { key: fromEnvironment, tier: 'environment' }
        : null
      const alternate = versionUnknown
        ? ((await readOpenCodeV1GoKey(environment, false)) ?? environmentKey)
        : null
      return {
        ...fromDatabase,
        tier: 'opencode-credential-database',
        ...(alternate && alternate.key !== fromDatabase.key && { alternate })
      }
    }
    databaseUnreadable = fromDatabase.status === 'unreadable'
    consoleLogin = fromDatabase.consoleLogin
  }
  // OpenCode 2 ignores the inline value, so for an unknown version it must not hide auth.json.
  const stored =
    backend === 'v1' || versionUnknown
      ? await readOpenCodeV1GoKey(environment, !versionUnknown)
      : backend
        ? await readAuthFileGoKey(environment)
        : null
  if (stored) {
    return { status: 'found', ...stored, ...(consoleLogin && { consoleLogin }) }
  }
  // Without an enabled CLI the backend is only a hint, so its unreadable database keeps the env key.
  if (fromEnvironment && databaseUnreadable && detected?.source === 'enabled-cli') {
    return { status: 'credential-database-unreadable' }
  }
  if (fromEnvironment) {
    return {
      status: 'found',
      key: fromEnvironment,
      tier: 'environment',
      ...(consoleLogin && { consoleLogin })
    }
  }
  if (consoleLogin) {
    return { status: 'found', ...consoleLogin, tier: 'opencode-console-login' }
  }
  return { status: 'missing' }
}
