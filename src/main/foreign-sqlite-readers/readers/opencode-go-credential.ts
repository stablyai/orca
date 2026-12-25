import { readOpenCodeDatabase } from '../../ai-vault/scanners/opencode/sqlite/session-scanner-opencode-sqlite-open'
import { tableExists } from '../../opencode-usage/schema-helpers'
import {
  parseOpenCodeGoStoredCredential,
  type OpenCodeGoStoredCredential
} from '../opencode-go-credential-result'
import { isPlainRecord } from '../../../shared/validation/plain-record'

const GO_INTEGRATION_ID = 'opencode-go'
const CONSOLE_INTEGRATION_ID = 'opencode'
const CONSOLE_HOSTS = new Set(['opencode.ai', 'console.opencode.ai'])
// OpenCode's own credential order (packages/core/src/credential.ts).
const CREDENTIAL_ORDER = 'ORDER BY active DESC, time_created DESC, id DESC'
const MISSING: OpenCodeGoStoredCredential = { status: 'missing' }

function trimmed(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

// Parse failures stay here: V8 JSON errors quote the input, and the reader lane logs worker errors.
function credentialValue(row: unknown): Record<string, unknown> | null {
  if (!isPlainRecord(row) || typeof row.value !== 'string') {
    return null
  }
  try {
    const value: unknown = JSON.parse(row.value)
    return isPlainRecord(value) ? value : null
  } catch {
    return null
  }
}

// The usage URL is fixed on opencode.ai; never send it a token another console minted.
function isOpenCodeConsoleServer(server: unknown): boolean {
  if (server === undefined) {
    return true
  }
  if (typeof server !== 'string') {
    return false
  }
  try {
    const url = new URL(server)
    return url.protocol === 'https:' && url.port === '' && CONSOLE_HOSTS.has(url.hostname)
  } catch {
    return false
  }
}

function consoleCredential(value: Record<string, unknown>): OpenCodeGoStoredCredential | null {
  // Keys carry metadata in OpenCode 2.6 too (Credential.Key); never send a token another console minted.
  const metadata = isPlainRecord(value.metadata) ? value.metadata : {}
  if (!isOpenCodeConsoleServer(metadata.server)) {
    return null
  }
  // OpenCode 2.6.x stores the Go key under 'opencode' as a plain key; Go usage needs no org header.
  if (value.type === 'key') {
    return parseOpenCodeGoStoredCredential({
      status: 'found',
      integration: GO_INTEGRATION_ID,
      key: trimmed(value.key)
    })
  }
  // Refreshing would write OpenCode's database and rotate its login; OpenCode renews the token itself.
  // expires 0 means the issuer gave no lifetime (Credential.expiring in packages/core/src/credential.ts).
  if (
    value.type === 'oauth' &&
    typeof value.expires === 'number' &&
    value.expires !== 0 &&
    value.expires <= Date.now()
  ) {
    return null
  }
  const token = value.type === 'oauth' ? value.access : null
  // Without an org the key is likely Zen-only; OpenCode shows Go usage only for org-scoped sign-ins.
  return parseOpenCodeGoStoredCredential({
    status: 'found',
    integration: CONSOLE_INTEGRATION_ID,
    key: trimmed(token),
    orgId: trimmed(metadata.orgID)
  })
}

/** Open only in a worker. A /connect Go key wins; otherwise the active OpenCode Console sign-in. */
export function readOpenCodeGoStoredCredential(dbPath: string): OpenCodeGoStoredCredential {
  return readOpenCodeDatabase({
    dbPath,
    read: (db) => {
      if (!tableExists(db, 'credential')) {
        return MISSING
      }
      const goRows: unknown[] = db
        .prepare(
          `SELECT value FROM credential WHERE integration_id = ? ${CREDENTIAL_ORDER} LIMIT 8`
        )
        .all(GO_INTEGRATION_ID)
      for (const row of goRows) {
        const value = credentialValue(row)
        const found =
          value?.type === 'key'
            ? parseOpenCodeGoStoredCredential({
                status: 'found',
                integration: GO_INTEGRATION_ID,
                key: trimmed(value.key)
              })
            : null
        if (found) {
          return found
        }
      }
      // OpenCode's active connection is the first row in its order; legacy rows have no active flag.
      const login = credentialValue(
        db
          .prepare(
            `SELECT value FROM credential WHERE integration_id = ? ${CREDENTIAL_ORDER} LIMIT 1`
          )
          .get(CONSOLE_INTEGRATION_ID)
      )
      return (login && consoleCredential(login)) ?? MISSING
    }
  })
}
