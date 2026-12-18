import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  compareOpenCodeClaimPriority,
  listOpenCodeDatabases
} from '../../../opencode-usage/opencode-database-discovery'
import {
  foldWslUncPathCaseInsensitiveParts,
  isWslUncPath
} from '../../../../shared/file-access/wsl-paths'
import { stripWin32LongPathPrefix } from '../../../../shared/file-access/windows-path-access'
import { readEnvironmentVariable } from '../../../../shared/shell/launch/environment-overlay'
import { expandLeadingHomePath } from '../../../filesystem/home-path-expansion'
import { resolveOpenCodeDataDirectory } from '../../../opencode/accounts/opencode-data-directory'
import { readOpenCodeGoCredential } from '../../../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import { getManagedDataAccountService } from '../../../managed-data-accounts/service'
import { piStoredApiKey } from '../../../pi/pi-stored-credential-providers'
import { resolveLoginShellEnvironment } from '../../../startup/shell-environment/login-shell-environment'
import {
  detectOpenCodeCredentialBackend,
  type OpenCodeCredentialBackend
} from '../../../opencode/accounts/opencode-credential-backend'
import {
  createAuthFilesystemOperation,
  type SharedAuthFilesystemOperation
} from '../auth-filesystem-operation'

const OPENCODE_GO_INTEGRATION_ID = 'opencode-go'
// models.dev shares this variable between OpenCode and Go.
const OPENCODE_API_KEY_ENV = 'OPENCODE_API_KEY'
const PI_AGENT_DIR_ENV = 'PI_CODING_AGENT_DIR'
const AUTH_FILE_NAME = 'auth.json'
const MAX_AUTH_FILE_BYTES = 1_000_000
const PI_AUTH_READ_TIMEOUT_MS = 1_000
const piAuthReads = new Map<string, SharedAuthFilesystemOperation<string | null>>()

function readPiGoKey(accountDir: string, signal?: AbortSignal): Promise<string | null> {
  const path = join(accountDir, AUTH_FILE_NAME)
  const cacheKey = foldWslUncPathCaseInsensitiveParts(stripWin32LongPathPrefix(path)) ?? path
  let read = piAuthReads.get(cacheKey)
  if (!read || read.cancelledBeforeStart) {
    // Keep one read per path until the native I/O settles, even if all callers stop waiting.
    const pending = createAuthFilesystemOperation(
      path,
      () => piStoredApiKey(accountDir, OPENCODE_GO_INTEGRATION_ID),
      'pi'
    )
    piAuthReads.set(cacheKey, pending)
    const clearRead = () => {
      if (piAuthReads.get(cacheKey) === pending) {
        piAuthReads.delete(cacheKey)
      }
    }
    void pending.result.then(clearRead, clearRead)
    read = pending
  }
  return read.wait(signal, PI_AUTH_READ_TIMEOUT_MS).catch(() => null)
}

/** Nonsecret source label, safe to log. */
export type OpenCodeGoApiKeyTier =
  | 'settings'
  | 'environment'
  | 'opencode-auth-content'
  | 'opencode-auth-file'
  | 'opencode-credential-database'

/** Console sign-in usage is scoped to its org. */
type OpenCodeConsoleLoginResolution = {
  status: 'found'
  key: string
  tier: 'opencode-console-login'
  orgId: string
}

export type OpenCodeGoApiKeyResolution =
  | { status: 'found'; key: string; tier: OpenCodeGoApiKeyTier }
  | {
      status: 'found'
      key: string
      tier: 'pi-auth-file'
      consoleFallback?: OpenCodeConsoleLoginResolution
    }
  | OpenCodeConsoleLoginResolution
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
  environment: NodeJS.ProcessEnv = process.env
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
    const read = await readOpenCodeGoCredential(path)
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

/** Settings wins; V1 uses inline/file auth, V2 prefers SQLite, and OpenCode's stored keys outrank the shared env key.
 * Pi's Go key follows usable OpenCode keys and keeps the Console sign-in available as a fallback. */
export async function resolveOpenCodeGoApiKey(input: {
  settingsOverride?: string
  environment?: NodeJS.ProcessEnv
  backend?: OpenCodeCredentialBackend
  cwd?: string
  skipPi?: boolean
  signal?: AbortSignal
}): Promise<OpenCodeGoApiKeyResolution> {
  const override = trimmedKey(input.settingsOverride)
  if (override) {
    return { status: 'found', key: override, tier: 'settings' }
  }
  const environment = input.environment ?? { ...process.env }
  let piAgentDir = readEnvironmentVariable(environment, PI_AGENT_DIR_ENV)?.trim()
  if (!input.environment) {
    const accounts = getManagedDataAccountService()
    accounts.restoreOriginalEnvironment(environment)
    Object.assign(environment, accounts.launchEnvironment('opencode'))
    // Cache-only: rc-file exports of Finder/service-started hosts live only in the login-shell capture.
    const hasEnvironmentKey = Boolean(trimmedKey(environment[OPENCODE_API_KEY_ENV]))
    if (!hasEnvironmentKey || (!input.skipPi && !piAgentDir)) {
      const shellEnv = await resolveLoginShellEnvironment({ cachedOnly: true })
      const shellKey = trimmedKey(shellEnv[OPENCODE_API_KEY_ENV])
      if (!hasEnvironmentKey && shellKey) {
        environment[OPENCODE_API_KEY_ENV] = shellKey
      }
      piAgentDir ||= readEnvironmentVariable(shellEnv, PI_AGENT_DIR_ENV)?.trim()
    }
  }
  const detected = input.backend
    ? { backend: input.backend, managedCopy: false }
    : await detectOpenCodeCredentialBackend(environment, input.cwd)
  const backend = detected?.backend
  let databaseUnreadable = false
  let consoleLogin: OpenCodeConsoleLogin | undefined
  if (backend === 'v2') {
    const fromDatabase = await readOpenCodeCredentialDatabaseGoKey(environment)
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
  // An unreadable database can hide a Go key, so the shared env key may be for Zen.
  const withholdEnvironment = databaseUnreadable && !detected?.managedCopy
  if (fromEnvironment && !withholdEnvironment) {
    return { status: 'found', key: fromEnvironment, tier: 'environment' }
  }
  const consoleResolution: OpenCodeConsoleLoginResolution | undefined = consoleLogin && {
    status: 'found',
    ...consoleLogin,
    tier: 'opencode-console-login'
  }
  if (!input.skipPi && !input.signal?.aborted) {
    const home = homedir()
    const fromPi = await readPiGoKey(
      piAgentDir ? expandLeadingHomePath(piAgentDir, home) : join(home, '.pi', 'agent'),
      input.signal
    )
    if (fromPi) {
      return {
        status: 'found',
        key: fromPi,
        tier: 'pi-auth-file',
        ...(consoleResolution && { consoleFallback: consoleResolution })
      }
    }
  }
  if (fromEnvironment && withholdEnvironment) {
    return { status: 'credential-database-unreadable' }
  }
  return consoleResolution ?? { status: 'missing' }
}
