import { chmodSync, lstatSync, realpathSync, rmSync } from 'node:fs'
import { join, sep } from 'node:path'
import type {
  ManagedDataAccountProvider,
  ManagedDataAccountsState
} from '../../../shared/agent-accounts/managed-account-types'
import {
  ACCOUNT_ROSTER_MAX_ROWS,
  type OpenCodeRosterImportRow
} from '../../../shared/rpc-contract/accounts/account-roster-import-params'
import { hardenExistingSecureFile } from '../../../shared/secure-storage/secure-file'
import { captureDataAccountCredentials } from '../../managed-data-accounts/credential-capture'
import { isPendingManagedDataAccount } from '../../managed-data-accounts/managed-data-account-state'
import type { ManagedDataAccountService } from '../../managed-data-accounts/service'
import { tableExists } from '../../opencode-usage/schema-helpers'
import SyncDatabase from '../../sqlite/sync-database'

const MAX_DB_BYTES = 16 * 1024 * 1024
const CONVERSATION_TABLES = [
  'session',
  'session_v2',
  'message',
  'part',
  'todo',
  'session_message',
  'session_pending',
  'session_inbox',
  'session_input',
  'session_context_epoch',
  'instruction_blob',
  'instruction_entry',
  'instruction_state',
  'event'
]
const SIDECAR_SUFFIXES = ['-wal', '-shm', '-journal']
const PURE_KEY_SQL =
  "json_valid(credential.value) = 1 AND json_type(credential.value) = 'object' AND json_extract(credential.value, '$.type') IN ('key', 'api') AND NOT EXISTS (SELECT 1 FROM json_each(credential.value) WHERE key NOT IN ('type', 'key'))"

const orNullEnoent = <T>(fn: () => T): T | null => {
  try {
    return fn()
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return null
    }
    throw error
  }
}

export function assertNoSymlinkDir(profileDir: string, relDir: string): void {
  const full = join(profileDir, relDir)
  const st = orNullEnoent(() => lstatSync(full))
  if (!st) {
    return
  }
  if (st.isSymbolicLink() || !st.isDirectory()) {
    throw new Error('Unsafe managed account directory.')
  }
  if (!realpathSync(full).startsWith(realpathSync(profileDir) + sep)) {
    throw new Error('Unsafe managed account directory.')
  }
}

export function assertOwnedRegularOpenCodeDb(profileDir: string): string | null {
  const realProfile = orNullEnoent(() => realpathSync(profileDir))
  if (!realProfile) {
    return null
  }
  const dbPath = join(profileDir, 'data', 'opencode', 'opencode.db')
  for (const [p, wantFile] of [
    [join(profileDir, 'data'), false],
    [join(profileDir, 'data', 'opencode'), false],
    [dbPath, true]
  ] as const) {
    const st = orNullEnoent(() => lstatSync(p))
    if (!st) {
      return null
    }
    if (
      st.isSymbolicLink() ||
      (wantFile ? !st.isFile() || st.size > MAX_DB_BYTES : !st.isDirectory())
    ) {
      throw new Error('Unsafe OpenCode credential path.')
    }
  }
  if (!realpathSync(dbPath).startsWith(realProfile + sep)) {
    throw new Error('Unsafe OpenCode credential path.')
  }
  for (const suffix of SIDECAR_SUFFIXES) {
    const sidecar = `${dbPath}${suffix}`
    const st = orNullEnoent(() => lstatSync(sidecar))
    if (st && (st.isSymbolicLink() || !st.isFile())) {
      throw new Error('Unsafe OpenCode sidecar file.')
    }
  }
  return dbPath
}

export function assertCleanOpenCodeDb(db: SyncDatabase): void {
  db.pragma('query_only = ON')
  for (const table of CONVERSATION_TABLES) {
    if (tableExists(db, table) && db.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get()) {
      throw new Error('Importing OpenCode conversation databases is not supported.')
    }
  }
  if (!tableExists(db, 'credential')) {
    throw new Error('Unsupported OpenCode credential database.')
  }
}

function readActiveOpenCodeDbKeys(dbPath: string): {
  keys: { integrationId: string; key: string }[]
  missingIntegrations: string[]
} {
  const db = new SyncDatabase(dbPath, { readonly: true, fileMustExist: true, timeout: 1500 })
  try {
    assertCleanOpenCodeDb(db)
    const cols = new Set(
      (db.prepare('PRAGMA table_info(credential)').all() as { name: string }[]).map((c) => c.name)
    )
    if (!cols.has('integration_id') || !cols.has('value')) {
      return { keys: [], missingIntegrations: [] }
    }
    const keys: { integrationId: string; key: string }[] = []
    const missing = new Set<string>()
    const seenInt = new Set<string>()
    const record = (intId: unknown, key: unknown) => {
      if (typeof intId !== 'string' || seenInt.has(intId)) {
        return
      }
      seenInt.add(intId)
      if (typeof key === 'string' && key.trim() && keys.length < ACCOUNT_ROSTER_MAX_ROWS) {
        keys.push({ integrationId: intId, key: key.trim() })
      } else {
        missing.add(intId)
      }
    }
    if (cols.has('active')) {
      const orderBy = cols.has('created_at') ? 'ORDER BY created_at DESC' : ''
      const rows = db
        .prepare(
          `SELECT integration_id, CASE WHEN ${PURE_KEY_SQL} THEN json_extract(credential.value, '$.key') ELSE NULL END AS key FROM credential WHERE active = 1 ${orderBy} LIMIT 129`
        )
        .all() as { integration_id: string; key: string | null }[]
      rows.forEach((r) => record(r.integration_id, r.key))
    } else if (cols.has('id') && cols.has('created_at')) {
      const metaRows = db
        .prepare(
          'SELECT id, integration_id FROM credential ORDER BY created_at DESC, id DESC LIMIT 256'
        )
        .all() as { id: string; integration_id: string }[]
      const winStmt = db.prepare(
        `SELECT CASE WHEN ${PURE_KEY_SQL} THEN json_extract(credential.value, '$.key') ELSE NULL END AS key FROM credential WHERE id = ?`
      )
      for (const m of metaRows) {
        if (typeof m.integration_id !== 'string' || seenInt.has(m.integration_id)) {
          continue
        }
        record(m.integration_id, (winStmt.get(m.id) as { key: string | null } | undefined)?.key)
      }
    }
    return { keys, missingIntegrations: Array.from(missing).slice(0, ACCOUNT_ROSTER_MAX_ROWS) }
  } finally {
    db.close()
  }
}

/** Read-only SQL projection of OpenCode profiles (active filtered keys + inactive metadata-only pending rows). */
export async function projectOpenCodeFilteredKeysV1(deps: {
  service: Pick<ManagedDataAccountService, 'list' | 'runRosterOp'>
  pausedIds?: ReadonlySet<string>
}): Promise<{ accounts: OpenCodeRosterImportRow[]; selectedIndex: number | null } | undefined> {
  return deps.service.runRosterOp(async ({ root, assertOwned }) => {
    const state = deps.service.list('opencode')
    if (state.accounts.length === 0) {
      return undefined
    }
    const activeId = state.activeAccountId?.toLowerCase() ?? null
    const accounts: OpenCodeRosterImportRow[] = []
    let selectedIndex: number | null = null
    for (const account of state.accounts) {
      const id = account.id.toLowerCase()
      const isActive = activeId === id
      let keys: { integrationId: string; key: string }[] = []
      let missingIntegrations: string[] = []
      if (isActive && !account.signedOutAt && !isPendingManagedDataAccount(account)) {
        const dir = join(root, 'opencode', id)
        if (orNullEnoent(() => (assertOwned(dir), true))) {
          const dbPath = assertOwnedRegularOpenCodeDb(dir)
          if (dbPath) {
            const res = readActiveOpenCodeDbKeys(dbPath)
            keys = res.keys
            missingIntegrations = res.missingIntegrations
          }
        }
      }
      if (isActive) {
        selectedIndex = accounts.length
      }
      const paused = Array.from(deps.pausedIds ?? []).some((p) => p.toLowerCase() === id)
      accounts.push({
        id,
        label: account.label,
        paused,
        keys,
        ...(missingIntegrations.length > 0 ? { missingIntegrations } : {})
      })
    }
    return { accounts, selectedIndex }
  })
}

export function hardenAndVerifyOpenCodeDb(dbPath: string): void {
  if (process.platform !== 'win32') {
    chmodSync(join(dbPath, '..'), 0o700)
  }
  hardenExistingSecureFile(dbPath)
  for (const suffix of ['-wal', '-shm']) {
    try {
      hardenExistingSecureFile(`${dbPath}${suffix}`)
    } catch {
      // Sidecars are optional.
    }
  }
  if (process.platform !== 'win32' && (lstatSync(dbPath).mode & 0o077) !== 0) {
    throw new Error('Could not restrict OpenCode credential database permissions.')
  }
}

export function isProvenUnregisteredDataAccount(
  service: Pick<ManagedDataAccountService, 'list'>,
  provider: ManagedDataAccountProvider,
  id: string
): boolean {
  try {
    return !service.list(provider).accounts.some((a) => a.id.toLowerCase() === id)
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === 'ENOENT'
  }
}

/** Complete an existing empty pending Devin or OpenCode profile in place via local isolated capture. */
export async function captureIntoPendingDataProfile(
  service: Pick<ManagedDataAccountService, 'list' | 'runRosterOp'>,
  provider: ManagedDataAccountProvider,
  accountId: string,
  sourceDataHome: string
): Promise<ManagedDataAccountsState> {
  return service.runRosterOp(async ({ root, assertOwned, persist }) => {
    const state = service.list(provider)
    const id = accountId.toLowerCase()
    const idx = state.accounts.findIndex((a) => a.id.toLowerCase() === id)
    if (idx === -1 || !isPendingManagedDataAccount(state.accounts[idx])) {
      throw new Error('Pending managed account not found.')
    }
    const dir = join(root, provider, id)
    assertOwned(dir)
    assertNoSymlinkDir(dir, 'data')
    const dataDir = join(dir, 'data')
    try {
      const integrations = await captureDataAccountCredentials(provider, sourceDataHome, dataDir)
      if (integrations.length === 0) {
        throw new Error('No credentials were captured.')
      }
      const { signedOutAt: _drop, ...rest } = state.accounts[idx]
      const accounts = state.accounts.map((a, i) => (i === idx ? { ...rest, integrations } : a))
      return persist(provider, { ...state, accounts })
    } catch (error) {
      rmSync(dataDir, { recursive: true, force: true })
      throw error
    }
  })
}
