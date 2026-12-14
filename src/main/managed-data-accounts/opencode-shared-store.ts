import { randomUUID } from 'node:crypto'
import { access, chmod, lstat, mkdir, realpath, rm } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { runProcess } from '@orca/process-host'
import { resolveCommandOnLocalPath } from '../ipc/command-path/command-path-resolver'
import { runOpenCodeSharedStoreInWorker } from '../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import type {
  OpenCodeRegistryWrite,
  OpenCodeSharedStoreOp
} from '../foreign-sqlite-readers/readers/opencode-shared-store-ops'
import {
  captureManagedDataAccountOriginalEnvironment,
  restoreManagedDataAccountEnvironment
} from '../../shared/agent-launch/environment/managed-data-account-environment'
import type {
  ManagedDataAccountSummary,
  ManagedDataAccountsState
} from '../../shared/agent-accounts/managed-account-types'
import type { OpenCodeCapturedCredential } from './credential-capture'
import { managedDataAccountStateSchema } from './managed-data-account-state'

export type OpenCodeSharedStoreRunner = (
  op: OpenCodeSharedStoreOp
) => Promise<OpenCodeCapturedCredential[] | null>
export type OpenCodeSharedStoreHost = {
  root: string
  runOp: OpenCodeSharedStoreRunner
  prepareRegistryWrite: (next: ManagedDataAccountsState) => {
    checked: ManagedDataAccountsState
    registryWrite: OpenCodeRegistryWrite
  }
  publish: (state: ManagedDataAccountsState) => ManagedDataAccountsState
  persist: (state: ManagedDataAccountsState) => ManagedDataAccountsState
}

export const sharedOpenCodeDirectory = (r: string) => join(r, 'opencode', 'shared')
export const sharedOpenCodeDataHome = (r: string) => join(r, 'opencode', 'shared', 'data')
export const sharedDevinSessionsDir = (r: string) => join(r, 'devin', 'sessions')
export function ownedSharedDevinSessionsDir(
  root: string,
  pathExists: (path: string) => boolean,
  assertOwned: (path: string) => void
): string {
  const dir = sharedDevinSessionsDir(root)
  if (pathExists(dir)) {
    assertOwned(dir)
  }
  return dir
}
export const sharedOpenCodeDatabasePath = (r: string) =>
  join(r, 'opencode', 'shared', 'data', 'opencode', 'opencode.db')
export const legacyOpenCodeDatabasePath = (r: string, id: string) =>
  join(r, 'opencode', id.toLowerCase(), 'data', 'opencode', 'opencode.db')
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
export const compatibleWithSharedOpenCodePool = (
  state: ManagedDataAccountsState,
  integrations: readonly string[]
) => {
  const existing = state.accounts.find(isSharedOpenCodeAccount)
  const [a, b] = [new Set(existing?.integrations ?? integrations), new Set(integrations)]
  return integrations.length > 0 && a.size === b.size && [...a].every((id) => b.has(id))
}
export const pathExistsAsync = (p: string) =>
  access(p).then(
    () => true,
    () => false
  )
export const removeSharedDbFiles = (dbPath: string) =>
  Promise.all([dbPath, `${dbPath}-wal`, `${dbPath}-shm`].map((p) => rm(p, { force: true }))).then(
    () => {}
  )

export async function assertOwnedAccountPathAsync(root: string, path: string): Promise<void> {
  const [rs, ps, rr, pr] = await Promise.all([
    lstat(root),
    lstat(path),
    realpath(root),
    realpath(path)
  ])
  if (rs.isSymbolicLink() || ps.isSymbolicLink() || !pr.startsWith(rr + sep)) {
    throw new Error('Managed account path is outside Orca account storage.')
  }
}

export async function deleteSharedOpenCodeCredentials(
  root: string,
  provider: 'opencode' | 'devin',
  ids: readonly string[] | undefined,
  remaining: ManagedDataAccountsState,
  runOp: OpenCodeSharedStoreRunner = runOpenCodeSharedStoreInWorker
): Promise<void> {
  const dbPath = sharedOpenCodeDatabasePath(root)
  const keep = new Set(remaining.accounts.flatMap((a) => a.credentialIds ?? []))
  const del = provider === 'opencode' && ids ? ids.filter((id) => !keep.has(id)) : []
  if (del.length && (await pathExistsAsync(dbPath))) {
    await runOp({ op: 'delete', dbPath, ids: del })
  }
}

export async function bootstrapSharedOpenCodeFromImport(
  root: string,
  rows: readonly OpenCodeCapturedCredential[]
): Promise<void> {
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
    await assertOwnedAccountPathAsync(root, dir)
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
  await assertOwnedAccountPathAsync(root, dbPath)
  if (process.platform !== 'win32') {
    await chmod(dbPath, 0o600).catch(() => {})
  }
}

export async function reconcileLegacyAndSharedCredentials(
  host: Pick<OpenCodeSharedStoreHost, 'root' | 'runOp'>,
  accountId: string,
  integrations: readonly string[],
  credentialIds: readonly string[]
): Promise<void> {
  const legacyDbPath = legacyOpenCodeDatabasePath(host.root, accountId)
  const sharedDbPath = sharedOpenCodeDatabasePath(host.root)
  if (!(await pathExistsAsync(legacyDbPath)) || !(await pathExistsAsync(sharedDbPath))) {
    return
  }
  await Promise.all([
    assertOwnedAccountPathAsync(host.root, legacyDbPath),
    assertOwnedAccountPathAsync(host.root, sharedDbPath)
  ])
  await host.runOp({ op: 'reconcile', legacyDbPath, sharedDbPath, integrations, credentialIds })
}

export function openCodeTranscriptEnvironments(
  root: string,
  state: ManagedDataAccountsState,
  pathExists: (path: string) => boolean,
  assertOwned: (path: string) => void,
  envForAccount: (id: string) => Record<string, string>
): Record<string, string>[] {
  const envs: Record<string, string>[] = []
  if (pathExists(sharedOpenCodeDataHome(root))) {
    assertOwned(sharedOpenCodeDirectory(root))
    envs.push(sharedOpenCodeEnvironment(root))
  }
  for (const a of [
    ...state.accounts.filter((x) => x.id === state.activeAccountId),
    ...state.accounts.filter((x) => x.id !== state.activeAccountId)
  ]) {
    const dir = join(root, 'opencode', a.id.toLowerCase())
    if (!isSharedOpenCodeAccount(a)) {
      envs.push(envForAccount(a.id))
    } else if (pathExists(join(dir, 'data'))) {
      assertOwned(dir)
      envs.push(accountDataEnv('opencode', dir))
    }
  }
  return envs
}

export function devinTranscriptEnvironments(
  root: string,
  state: ManagedDataAccountsState,
  pathExists: (path: string) => boolean,
  assertOwned: (path: string) => void,
  envForAccount: (id: string) => Record<string, string>
): Record<string, string>[] {
  const envs: Record<string, string>[] = []
  const shared = sharedDevinSessionsDir(root)
  if (pathExists(join(shared, 'cli'))) {
    assertOwned(shared)
    envs.push({ DEVIN_SESSIONS_DIR: shared })
  }
  for (const a of [
    ...state.accounts.filter((x) => x.id === state.activeAccountId),
    ...state.accounts.filter((x) => x.id !== state.activeAccountId)
  ]) {
    envs.push(envForAccount(a.id))
  }
  return envs
}

export function prepareOpenCodeRegistryWrite(
  root: string,
  state: ManagedDataAccountsState,
  readRaw: (path: string) => string
) {
  const checked = managedDataAccountStateSchema.parse(state)
  const path = join(root, 'opencode', 'accounts.json')
  let prevContent: string | undefined
  try {
    prevContent = readRaw(path)
  } catch (e) {
    if (!(e instanceof Error && 'code' in e && e.code === 'ENOENT')) {
      throw e
    }
  }
  return { checked, registryWrite: { path, nextContent: JSON.stringify(checked), prevContent } }
}

export function notifyAccountListeners(listeners: ReadonlySet<() => void>): void {
  for (const fn of listeners) {
    try {
      fn()
    } catch {
      console.warn('[managed-data-accounts] Account change listener failed.')
    }
  }
}

export type InlineAuthBaseline = { value: string; selections: Set<string> }

export function captureInlineAuthBaseline(
  baselines: Map<string, InlineAuthBaseline>,
  env: Record<string, string>,
  selected: Record<string, string>
): void {
  const value = env.OPENCODE_AUTH_CONTENT
  let ref: string | undefined
  if (value && selected.OPENCODE_AUTH_CONTENT === '') {
    if (Buffer.byteLength(value, 'utf8') > 64 * 1024) {
      throw new Error('Inline authentication exceeds the managed launch limit.')
    }
    const sel = JSON.stringify([selected.XDG_DATA_HOME, selected.XDG_STATE_HOME])
    const existing = [...baselines].find(([, e]) => e.value === value)
    if (existing) {
      if (!existing[1].selections.has(sel) && existing[1].selections.size >= 64) {
        throw new Error('Managed inline authentication context limit reached.')
      }
      existing[1].selections.add(sel)
      ref = existing[0]
    } else {
      if (baselines.size >= 64) {
        throw new Error('Managed inline authentication baseline limit reached.')
      }
      ref = randomUUID()
      baselines.set(ref, { value, selections: new Set([sel]) })
    }
  }
  captureManagedDataAccountOriginalEnvironment(env, ref)
}

export function restoreInlineAuthBaseline(
  baselines: ReadonlyMap<string, InlineAuthBaseline>,
  env: Record<string, string | undefined>
): void {
  const sel = JSON.stringify([env.ORCA_DATA_ACCOUNT_DATA_HOME, env.ORCA_DATA_ACCOUNT_STATE_HOME])
  const owns =
    env.ORCA_DATA_ACCOUNT_PROVIDER === 'opencode' &&
    env.OPENCODE_AUTH_CONTENT === '' &&
    env.OPENCODE_DB === 'opencode.db' &&
    env.XDG_DATA_HOME === env.ORCA_DATA_ACCOUNT_DATA_HOME &&
    env.XDG_STATE_HOME === env.ORCA_DATA_ACCOUNT_STATE_HOME
  restoreManagedDataAccountEnvironment(env, true, (ref) =>
    owns && baselines.get(ref)?.selections.has(sel) ? baselines.get(ref)?.value : undefined
  )
}
