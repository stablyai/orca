import { lstatSync, realpathSync, rmSync } from 'node:fs'
import { join, sep } from 'node:path'
import type {
  ManagedDataAccountProvider,
  ManagedDataAccountsState
} from '../../../shared/agent-accounts/managed-account-types'
import type { OpenCodeRosterImportRow } from '../../../shared/rpc-contract/accounts/account-roster-import-params'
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

/** Read-only SQL projection of active OpenCode key/api credentials; never selects raw JSON, OAuth, or wellknown. */
export async function projectOpenCodeFilteredKeysV1(deps: {
  service: Pick<ManagedDataAccountService, 'list' | 'runRosterOp'>
  pausedIds?: ReadonlySet<string>
}): Promise<{ accounts: OpenCodeRosterImportRow[]; selectedIndex: number | null } | undefined> {
  return deps.service.runRosterOp(async ({ root, assertOwned }) => {
    const state = deps.service.list('opencode')
    const activeId = state.activeAccountId?.toLowerCase()
    const active = activeId
      ? state.accounts.find(
          (a) =>
            a.id.toLowerCase() === activeId && !a.signedOutAt && !isPendingManagedDataAccount(a)
        )
      : undefined
    if (!active) {
      return undefined
    }
    const id = active.id.toLowerCase()
    const dir = join(root, 'opencode', id)
    if (!orNullEnoent(() => (assertOwned(dir), true))) {
      return undefined
    }
    const dbPath = assertOwnedRegularOpenCodeDb(dir)
    if (!dbPath) {
      return undefined
    }
    const db = new SyncDatabase(dbPath, { readonly: true, fileMustExist: true, timeout: 1500 })
    try {
      assertCleanOpenCodeDb(db)
      const cols = new Set(
        (db.prepare('PRAGMA table_info(credential)').all() as { name: string }[]).map((c) => c.name)
      )
      const hasActive = cols.has('active')
      const orderBy =
        hasActive && cols.has('created_at')
          ? 'ORDER BY active DESC, created_at DESC'
          : hasActive
            ? 'ORDER BY active DESC'
            : ''
      const activeFilter = hasActive ? 'AND active = 1' : ''
      const keyRows = db
        .prepare(
          `SELECT integration_id, json_extract(value, '$.key') AS key FROM credential WHERE json_valid(value) = 1 AND json_extract(value, '$.type') IN ('key', 'api') ${activeFilter} ${orderBy} LIMIT 65`
        )
        .all() as { integration_id: string; key: string }[]
      const keys: { integrationId: string; key: string }[] = []
      const seenInt = new Set<string>()
      for (const r of keyRows) {
        if (
          typeof r.integration_id !== 'string' ||
          typeof r.key !== 'string' ||
          !r.key.trim() ||
          seenInt.has(r.integration_id)
        ) {
          continue
        }
        seenInt.add(r.integration_id)
        if (keys.length < 64) {
          keys.push({ integrationId: r.integration_id, key: r.key.trim() })
        }
      }
      const otherRows = db
        .prepare(
          `SELECT DISTINCT integration_id FROM credential WHERE json_valid(value) = 1 AND json_extract(value, '$.type') NOT IN ('key', 'api') ${activeFilter} LIMIT 65`
        )
        .all() as { integration_id: string }[]
      const missingIntegrations = otherRows
        .map((r) => r.integration_id)
        .filter((x) => typeof x === 'string' && !seenInt.has(x))
      const paused = Array.from(deps.pausedIds ?? []).some((p) => p.toLowerCase() === id)
      return {
        accounts: [
          {
            id,
            label: active.label,
            paused,
            keys,
            ...(missingIntegrations.length > 0 ? { missingIntegrations } : {})
          }
        ],
        selectedIndex: 0
      }
    } finally {
      db.close()
    }
  })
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
    const dataDir = join(dir, 'data')
    try {
      const integrations = await captureDataAccountCredentials(provider, sourceDataHome, dataDir)
      const { signedOutAt: _drop, ...rest } = state.accounts[idx]
      const accounts = state.accounts.map((a, i) => (i === idx ? { ...rest, integrations } : a))
      return persist(provider, { ...state, accounts })
    } catch (error) {
      rmSync(dataDir, { recursive: true, force: true })
      throw error
    }
  })
}
