import { access, chmod, mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { resolveCommandOnLocalPath } from '../ipc/command-path/command-path-resolver'
import { runOpenCodeSharedStoreInWorker } from '../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import type {
  ManagedDataAccountSummary,
  ManagedDataAccountsState
} from '../../shared/agent-accounts/managed-account-types'
import type { OpenCodeCapturedCredential } from './credential-capture'

export const sharedOpenCodeDirectory = (r: string) => join(r, 'opencode', 'shared')
export const sharedOpenCodeDataHome = (r: string) => join(r, 'opencode', 'shared', 'data')
export const sharedOpenCodeDatabasePath = (r: string) =>
  join(r, 'opencode', 'shared', 'data', 'opencode', 'opencode.db')
export const accountDataEnv = (p: 'opencode' | 'devin', d: string) => ({
  XDG_DATA_HOME: join(d, 'data'),
  XDG_STATE_HOME: join(d, 'state'),
  ...(p === 'opencode' ? { OPENCODE_DB: 'opencode.db', OPENCODE_AUTH_CONTENT: '' } : {})
})
export const sharedOpenCodeEnvironment = (r: string) =>
  accountDataEnv('opencode', sharedOpenCodeDirectory(r))
export const isSharedOpenCodeAccount = (
  a: Pick<ManagedDataAccountSummary, 'integrations' | 'credentialIds'> | undefined
): a is Pick<ManagedDataAccountSummary, 'integrations'> & { credentialIds: string[] } =>
  Boolean(a?.credentialIds?.length && a.credentialIds.length === a.integrations.length)
export function compatibleWithSharedOpenCodePool(
  state: ManagedDataAccountsState,
  integrations: readonly string[]
) {
  const existing = state.accounts.find((a) => isSharedOpenCodeAccount(a))
  if (!integrations.length) {
    return false
  }
  const [a, b] = [new Set(existing?.integrations ?? integrations), new Set(integrations)]
  return a.size === b.size && [...a].every((id) => b.has(id))
}
export const pathExistsAsync = (p: string) =>
  access(p).then(
    () => true,
    () => false
  )
export const removeSharedDbFiles = async (dbPath: string) => {
  await Promise.all([dbPath, `${dbPath}-wal`, `${dbPath}-shm`].map((p) => rm(p, { force: true })))
}

export async function importRowsIntoSharedOpenCodeDb<T>(
  dbPath: string,
  rows: readonly OpenCodeCapturedCredential[],
  owned: ReadonlySet<string>,
  writeRegistry: () => T
): Promise<T> {
  await runOpenCodeSharedStoreInWorker({ op: 'import', dbPath, rows, ownedIds: [...owned] })
  try {
    return writeRegistry()
  } catch (error) {
    await runOpenCodeSharedStoreInWorker({
      op: 'delete',
      dbPath,
      ids: rows.map((r) => r.id)
    }).catch(() => {})
    throw error
  }
}

export async function activateSharedOpenCodeCredentials<T>(
  dbPath: string,
  integrations: readonly string[],
  credentialIds: readonly string[],
  writeRegistry: () => T
): Promise<T> {
  await runOpenCodeSharedStoreInWorker({ op: 'activate', dbPath, integrations, credentialIds })
  return writeRegistry()
}

export async function deleteSharedOpenCodeCredentials(
  root: string,
  provider: 'opencode' | 'devin',
  ids: readonly string[] | undefined,
  remaining: ManagedDataAccountsState
): Promise<void> {
  const dbPath = sharedOpenCodeDatabasePath(root)
  const keep = new Set(remaining.accounts.flatMap((a) => a.credentialIds ?? []))
  const del = provider === 'opencode' && ids ? ids.filter((id) => !keep.has(id)) : []
  if (del.length && (await pathExistsAsync(dbPath))) {
    await runOpenCodeSharedStoreInWorker({ op: 'delete', dbPath, ids: del })
  }
}

export async function bootstrapSharedOpenCodeFromImport(
  root: string,
  rows: readonly OpenCodeCapturedCredential[],
  assertOwned?: (path: string) => Promise<void> | void
) {
  const dbPath = sharedOpenCodeDatabasePath(root)
  if (await pathExistsAsync(dbPath)) {
    return
  }
  const env = { ...process.env, ...sharedOpenCodeEnvironment(root) }
  const found = await Promise.all(
    ['opencode2', 'opencode'].map((c) => resolveCommandOnLocalPath(c, { env }))
  )
  for (const sub of ['data', 'state']) {
    const dir = join(sharedOpenCodeDirectory(root), sub)
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await assertOwned?.(dir)
  }
  const input = JSON.stringify(
    rows.map((r) => ({
      id: r.id,
      integrationID: r.integrationId,
      label: r.label,
      active: true,
      value: JSON.parse(r.value)
    }))
  )
  for (const program of new Set(found.filter((p): p is string => Boolean(p)))) {
    const res = await runProcess({
      program,
      args: ['auth', 'import', '--standalone'],
      env,
      input,
      timeoutMs: 15_000
    })
    if (res.code === 0 && (await pathExistsAsync(dbPath))) {
      break
    }
    await removeSharedDbFiles(dbPath)
  }
  if (!(await pathExistsAsync(dbPath))) {
    throw new Error('Could not initialize shared OpenCode 2 credential database.')
  }
  await assertOwned?.(dbPath)
  if (process.platform !== 'win32') {
    await chmod(dbPath, 0o600).catch(() => {})
  }
  try {
    await runOpenCodeSharedStoreInWorker({ op: 'verify', dbPath, rows })
  } catch (error) {
    await removeSharedDbFiles(dbPath)
    throw error
  }
}

export async function reconcileLegacyAndSharedCredentials(
  legacyDbPath: string,
  sharedDbPath: string,
  integrations: readonly string[],
  credentialIds: readonly string[]
): Promise<void> {
  if (!(await pathExistsAsync(legacyDbPath)) || !(await pathExistsAsync(sharedDbPath))) {
    return
  }
  await runOpenCodeSharedStoreInWorker({
    op: 'reconcile',
    legacyDbPath,
    sharedDbPath,
    integrations,
    credentialIds
  })
}
