import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  compareOpenCodeClaimPriority,
  listOpenCodeDatabases
} from '../../../opencode-usage/opencode-database-discovery'
import { isWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { resolveOpenCodeDataDirectory } from '../../../opencode/accounts/opencode-data-directory'
import { readOpenCodeGoCredential } from '../../../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import { getManagedDataAccountService } from '../../../managed-data-accounts/service'
import { isSharedOpenCodeAccount } from '../../../managed-data-accounts/opencode-shared-store'
import { resolveLoginShellEnvironment } from '../../../startup/shell-environment/login-shell-environment'
import {
  detectOpenCodeCredentialBackend,
  type OpenCodeCredentialBackend
} from '../../../opencode/accounts/opencode-credential-backend'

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

export type OpenCodeGoApiKeyResolution =
  | { status: 'found'; key: string; tier: OpenCodeGoApiKeyTier }
  /** Console sign-in usage is scoped to its org. */
  | { status: 'found'; key: string; tier: 'opencode-console-login'; orgId: string }
  | { status: 'missing' }
  /** A credential database failed to read while OPENCODE_API_KEY was set. */
  | { status: 'credential-database-unreadable' }

type OpenCodeConsoleLogin = { key: string; orgId: string }

export type OpenCodeCredentialDatabaseGoKeyRead =
  | { status: 'found'; key: string }
  /** consoleLogin: the first OpenCode Console sign-in seen; callers try it after every Go key tier. */
  | { status: 'missing' | 'unreadable'; consoleLogin?: OpenCodeConsoleLogin }

export function getOpenCodeAuthFilePath(
  environment: NodeJS.ProcessEnv = process.env,
  homeDirectory?: string
): string {
  return join(resolveOpenCodeDataDirectory(environment, homeDirectory), AUTH_FILE_NAME)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function keyFromCredentialRecord(value: unknown): string | null {
  if (!isRecord(value) || value.type !== 'api') {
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
        key: isRecord(parsed) ? keyFromCredentialRecord(parsed[OPENCODE_GO_INTEGRATION_ID]) : null
      }
    } catch {
      // V1 ignores invalid inline JSON and then reads auth.json.
    }
  }
  return { configured: false, key: null }
}

/** OpenCode 1.x /connect stores opencode-go as an api record with a key in auth.json. */
export function readOpenCodeAuthFileGoKey(
  environment: NodeJS.ProcessEnv = process.env,
  homeDirectory?: string
): string | null {
  const path = getOpenCodeAuthFilePath(environment, homeDirectory)
  if (!existsSync(path)) {
    return null
  }
  try {
    const raw = readFileSync(path, 'utf-8')
    if (raw.length > MAX_AUTH_FILE_BYTES) {
      return null
    }
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed)) {
      return null
    }
    return keyFromCredentialRecord(parsed[OPENCODE_GO_INTEGRATION_ID])
  } catch {
    return null
  }
}

function isMissingPathError(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    (error.code === 'ENOENT' || error.code === 'ENOTDIR')
  )
}

/** OpenCode 2 imports auth.json once, then /connect writes SQLite; fresh installs can have no legacy entry.
 * V1 can also populate the table, so only V2 execution authority may select it.
 * Distinguish absent keys from database discovery/open/query failures; reads run in the SQLite worker. */
export async function readOpenCodeCredentialDatabaseGoKey(
  environment: NodeJS.ProcessEnv = process.env,
  credentialIds?: readonly string[]
): Promise<OpenCodeCredentialDatabaseGoKeyRead> {
  let sawUnreadable = false
  let paths: string[]
  try {
    const listed = await listOpenCodeDatabases(
      undefined,
      (path, error) => {
        // UNC databases are never opened here, so their listing failure supplies no read evidence.
        if (!isWslUncPath(path) && !isMissingPathError(error)) {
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
    const read = await readOpenCodeGoCredential(path, credentialIds)
    if (read.status === 'found') {
      if (read.integration === 'opencode-go') {
        return { status: 'found', key: read.key }
      }
      consoleLogin ??= { key: read.key, orgId: read.orgId }
    }
    // An unreadable/foreign/locked DB may hold a key; continue looking before declaring absence.
    sawUnreadable ||= read.status === 'unreadable'
  }
  return { status: sawUnreadable ? 'unreadable' : 'missing', ...(consoleLogin && { consoleLogin }) }
}

/** Settings wins; V1 uses inline/file auth, V2 prefers SQLite, and stored keys outrank the shared env key.
 * Unknown backends may use only env; unreadable V2 databases withhold env because it may belong to Zen.
 * An OpenCode 2 Console sign-in comes last: it is often Zen-only and must not mask a working Go key. */
export async function resolveOpenCodeGoApiKey(input: {
  settingsOverride?: string
  environment?: NodeJS.ProcessEnv
  backend?: OpenCodeCredentialBackend
  cwd?: string
}): Promise<OpenCodeGoApiKeyResolution> {
  const override = trimmedKey(input.settingsOverride)
  if (override) {
    return { status: 'found', key: override, tier: 'settings' }
  }
  const environment = input.environment ?? { ...process.env }
  let managedCredentialIds: readonly string[] | undefined
  if (!input.environment) {
    const accounts = getManagedDataAccountService()
    accounts.restoreOriginalEnvironment(environment)
    const state = typeof accounts.list === 'function' ? accounts.list('opencode') : undefined
    const active = state?.accounts.find((a) => a.id === state.activeAccountId)
    if (active && state) {
      Object.assign(environment, accounts.environmentForAccount('opencode', active.id, state))
      managedCredentialIds = isSharedOpenCodeAccount(active) ? active.credentialIds : undefined
    } else if (!state) {
      Object.assign(environment, accounts.launchEnvironment('opencode'))
    }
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
    ? { backend: input.backend, managedCopy: false }
    : await detectOpenCodeCredentialBackend(environment, input.cwd)
  const backend = detected?.backend
  let databaseUnreadable = false
  let consoleLogin: OpenCodeConsoleLogin | undefined
  if (backend === 'v2') {
    const fromDatabase = await readOpenCodeCredentialDatabaseGoKey(
      environment,
      managedCredentialIds
    )
    if (fromDatabase.status === 'found') {
      return { status: 'found', key: fromDatabase.key, tier: 'opencode-credential-database' }
    }
    databaseUnreadable = fromDatabase.status === 'unreadable'
    consoleLogin = fromDatabase.consoleLogin
  }
  const inline = backend === 'v1' ? readOpenCodeInlineGoKey(environment) : null
  if (inline?.key) {
    return { status: 'found', key: inline.key, tier: 'opencode-auth-content' }
  }
  const fromAuthFile =
    backend && !inline?.configured ? readOpenCodeAuthFileGoKey(environment) : null
  if (fromAuthFile) {
    return { status: 'found', key: fromAuthFile, tier: 'opencode-auth-file' }
  }
  const fromEnvironment = trimmedKey(environment[OPENCODE_API_KEY_ENV])
  // Orca's own copy is only a hint, so its unreadable database does not withhold the env key.
  if (fromEnvironment && databaseUnreadable && !detected?.managedCopy) {
    return { status: 'credential-database-unreadable' }
  }
  if (fromEnvironment) {
    return { status: 'found', key: fromEnvironment, tier: 'environment' }
  }
  if (consoleLogin) {
    return { status: 'found', ...consoleLogin, tier: 'opencode-console-login' }
  }
  return { status: 'missing' }
}
