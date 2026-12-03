import { readNodeFileWithinLimit } from '../../../../shared/file-content/node-bounded-file-reader'
import { readOpenCodeGoDatabaseKey } from '../../../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import {
  isRecord,
  keyFromCredentialRecord,
  trimmedKey,
  type OpenCodeCredentialDatabaseGoKeyRead
} from '../../../foreign-sqlite-readers/opencode-go-key-result'
import { join } from 'node:path'
import {
  compareOpenCodeClaimPriority,
  listOpenCodeDatabases
} from '../../../opencode-usage/opencode-database-discovery'
import { isWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { resolveOpenCodeDataDirectory } from '../../../opencode/accounts/opencode-data-directory'
import { getManagedDataAccountService } from '../../../managed-data-accounts/service'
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
  | { status: 'missing' }
  /** A credential database failed to read while OPENCODE_API_KEY was set. */
  | { status: 'credential-database-unreadable' }

export function getOpenCodeAuthFilePath(
  environment: NodeJS.ProcessEnv = process.env,
  homeDirectory?: string
): string {
  return join(resolveOpenCodeDataDirectory(environment, homeDirectory), AUTH_FILE_NAME)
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
        key: isRecord(parsed)
          ? keyFromCredentialRecord(parsed[OPENCODE_GO_INTEGRATION_ID], 'api')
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
  const path = getOpenCodeAuthFilePath(environment, homeDirectory)
  try {
    const raw = await readNodeFileWithinLimit(path, MAX_AUTH_FILE_BYTES, { regularFileOnly: true })
    const parsed: unknown = JSON.parse(raw.buffer.toString('utf8'))
    if (!isRecord(parsed)) {
      return null
    }
    return keyFromCredentialRecord(parsed[OPENCODE_GO_INTEGRATION_ID], 'api')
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
 * Distinguish absent keys from database discovery/open/query failures. */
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
  for (const path of paths) {
    // Synchronous UNC database opens can hang main; leave other credential tiers available.
    if (isWslUncPath(path)) {
      continue
    }
    const result = await readOpenCodeGoDatabaseKey(path)
    if (result.status === 'found') {
      return result
    }
    sawUnreadable ||= result.status === 'unreadable'
  }
  return { status: sawUnreadable ? 'unreadable' : 'missing' }
}

/** Settings wins; V1 uses inline/file auth, V2 prefers SQLite, and stored keys outrank the shared env key.
 * Unknown backends may use only env; unreadable V2 databases withhold env because it may belong to Zen. */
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
  if (!input.environment) {
    const accounts = getManagedDataAccountService()
    accounts.restoreOriginalEnvironment(environment)
    Object.assign(environment, accounts.launchEnvironment('opencode'))
  }
  const backend = input.backend ?? (await detectOpenCodeCredentialBackend(environment, input.cwd))
  let databaseUnreadable = false
  if (backend === 'v2') {
    const fromDatabase = await readOpenCodeCredentialDatabaseGoKey(environment)
    if (fromDatabase.status === 'found') {
      return { status: 'found', key: fromDatabase.key, tier: 'opencode-credential-database' }
    }
    databaseUnreadable = fromDatabase.status === 'unreadable'
  }
  const inline = backend === 'v1' ? readOpenCodeInlineGoKey(environment) : null
  if (inline?.key) {
    return { status: 'found', key: inline.key, tier: 'opencode-auth-content' }
  }
  const fromAuthFile =
    backend && !inline?.configured ? await readOpenCodeAuthFileGoKey(environment) : null
  if (fromAuthFile) {
    return { status: 'found', key: fromAuthFile, tier: 'opencode-auth-file' }
  }
  const fromEnvironment = trimmedKey(environment[OPENCODE_API_KEY_ENV])
  if (fromEnvironment && databaseUnreadable) {
    return { status: 'credential-database-unreadable' }
  }
  if (fromEnvironment) {
    return { status: 'found', key: fromEnvironment, tier: 'environment' }
  }
  return { status: 'missing' }
}
