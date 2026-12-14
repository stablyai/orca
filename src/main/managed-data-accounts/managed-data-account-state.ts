import { randomUUID } from 'node:crypto'
import { lstat, mkdir, realpath } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import {
  captureManagedDataAccountOriginalEnvironment,
  restoreManagedDataAccountEnvironment
} from '../../shared/agent-launch/environment/managed-data-account-environment'
import type { ManagedDataAccountsState } from '../../shared/agent-accounts/managed-account-types'
import { runOpenCodeSharedStoreInWorker } from '../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import type { OpenCodeCapturedCredential } from './credential-capture'
import * as oc from './opencode-shared-store'

/** `accounts.json` for one provider; `signedOutAt` is set only after Orca saw a sign-in fail. */
export const managedDataAccountStateSchema = lazyZodSchema(() =>
  z.object({
    accounts: z
      .array(
        z.object({
          id: z.uuid(),
          label: z.string().min(1).max(120),
          integrations: z.array(z.string()).max(64),
          credentialIds: z.array(z.string().min(1)).max(64).optional(),
          createdAt: z.number(),
          signedOutAt: z.number().optional()
        })
      )
      .max(64),
    activeAccountId: z.uuid().nullable()
  })
)

export async function assertOwnedAccountPathAsync(root: string, path: string): Promise<void> {
  const [rootStat, pathStat, rootReal, pathReal] = await Promise.all([
    lstat(root),
    lstat(path),
    realpath(root),
    realpath(path)
  ])
  if (
    rootStat.isSymbolicLink() ||
    pathStat.isSymbolicLink() ||
    !pathReal.startsWith(rootReal + sep)
  ) {
    throw new Error('Managed account path is outside Orca account storage.')
  }
}

const MAX_INLINE_AUTH_BASELINES = 64
const MAX_INLINE_AUTH_BYTES = 64 * 1024

export type InlineAuthBaseline = { value: string; selections: Set<string> }

export function captureInlineAuthBaseline(
  baselines: Map<string, InlineAuthBaseline>,
  environment: Record<string, string>,
  selected: Record<string, string>
): void {
  const value = environment.OPENCODE_AUTH_CONTENT
  let reference: string | undefined
  if (value && selected.OPENCODE_AUTH_CONTENT === '') {
    if (Buffer.byteLength(value, 'utf8') > MAX_INLINE_AUTH_BYTES) {
      throw new Error('Inline authentication exceeds the managed launch limit.')
    }
    const selection = JSON.stringify([selected.XDG_DATA_HOME, selected.XDG_STATE_HOME])
    const existing = [...baselines].find(([, entry]) => entry.value === value)
    if (existing) {
      const [id, entry] = existing
      if (!entry.selections.has(selection) && entry.selections.size >= MAX_INLINE_AUTH_BASELINES) {
        throw new Error('Managed inline authentication context limit reached.')
      }
      entry.selections.add(selection)
      reference = id
    } else {
      if (baselines.size >= MAX_INLINE_AUTH_BASELINES) {
        throw new Error('Managed inline authentication baseline limit reached.')
      }
      reference = randomUUID()
      baselines.set(reference, { value, selections: new Set([selection]) })
    }
  }
  captureManagedDataAccountOriginalEnvironment(environment, reference)
}

export function restoreInlineAuthBaseline(
  baselines: ReadonlyMap<string, { value: string; selections: Set<string> }>,
  environment: Record<string, string | undefined>
): void {
  const selection = JSON.stringify([
    environment.ORCA_DATA_ACCOUNT_DATA_HOME,
    environment.ORCA_DATA_ACCOUNT_STATE_HOME
  ])
  const ownsSelection =
    environment.ORCA_DATA_ACCOUNT_PROVIDER === 'opencode' &&
    environment.OPENCODE_AUTH_CONTENT === '' &&
    environment.OPENCODE_DB === 'opencode.db' &&
    environment.XDG_DATA_HOME === environment.ORCA_DATA_ACCOUNT_DATA_HOME &&
    environment.XDG_STATE_HOME === environment.ORCA_DATA_ACCOUNT_STATE_HOME
  restoreManagedDataAccountEnvironment(environment, true, (reference) => {
    const baseline = baselines.get(reference)
    return ownsSelection && baseline?.selections.has(selection) ? baseline.value : undefined
  })
}

export function notifyAccountListeners(listeners: ReadonlySet<() => void>): void {
  for (const listener of listeners) {
    try {
      listener()
    } catch {
      console.warn('[managed-data-accounts] Account change listener failed.')
    }
  }
}

export type SharedOpenCodeCallbacks = {
  root: string
  persist: (state: ManagedDataAccountsState) => ManagedDataAccountsState
}

export async function reconcileSharedOpenCodeStartup(
  cb: SharedOpenCodeCallbacks,
  provider: 'opencode' | 'devin',
  state: ManagedDataAccountsState
): Promise<void> {
  const active =
    provider === 'opencode' ? state.accounts.find((a) => a.id === state.activeAccountId) : undefined
  const dbPath = oc.sharedOpenCodeDatabasePath(cb.root)
  if (oc.isSharedOpenCodeAccount(active) && (await oc.pathExistsAsync(dbPath))) {
    await assertOwnedAccountPathAsync(cb.root, dbPath)
    const { integrations, credentialIds } = active
    await oc.activateSharedOpenCodeCredentials(dbPath, integrations, credentialIds, () => {})
  }
}

export function openCodeTranscriptEnvironments(
  root: string,
  state: ManagedDataAccountsState,
  pathExists: (path: string) => boolean,
  assertOwned: (path: string) => void,
  envForAccount: (id: string) => Record<string, string>
): Record<string, string>[] {
  const envs: Record<string, string>[] = []
  if (pathExists(oc.sharedOpenCodeDataHome(root))) {
    assertOwned(oc.sharedOpenCodeDirectory(root))
    envs.push(oc.sharedOpenCodeEnvironment(root))
  }
  const ordered = [
    ...state.accounts.filter((x) => x.id === state.activeAccountId),
    ...state.accounts.filter((x) => x.id !== state.activeAccountId)
  ]
  for (const a of ordered) {
    const dir = join(root, 'opencode', a.id.toLowerCase())
    if (!oc.isSharedOpenCodeAccount(a)) {
      envs.push(envForAccount(a.id))
    } else if (pathExists(join(dir, 'data'))) {
      assertOwned(dir)
      envs.push(oc.accountDataEnv('opencode', dir))
    }
  }
  return envs
}

export async function addSharedOpenCodeAccount(
  cb: SharedOpenCodeCallbacks,
  state: ManagedDataAccountsState,
  id: string,
  label: string,
  sourceDataHome: string
): Promise<ManagedDataAccountsState | null> {
  const sourceDb = join(sourceDataHome, 'opencode', 'opencode.db')
  const rows = await runOpenCodeSharedStoreInWorker({
    op: 'readLegacy',
    legacyDbPath: sourceDb,
    allowConversations: false
  })
  if (
    !rows ||
    !oc.compatibleWithSharedOpenCodePool(
      state,
      rows.map((r) => r.integrationId)
    )
  ) {
    return null
  }
  const dbPath = oc.sharedOpenCodeDatabasePath(cb.root)
  const build = (c: typeof rows): ManagedDataAccountsState => ({
    accounts: [
      ...state.accounts,
      {
        id,
        label,
        integrations: c.map((r) => r.integrationId),
        credentialIds: c.map((r) => r.id),
        createdAt: Date.now()
      }
    ],
    activeAccountId: id
  })
  if (!(await oc.pathExistsAsync(dbPath))) {
    await mkdir(join(oc.sharedOpenCodeDataHome(cb.root), 'opencode'), {
      recursive: true,
      mode: 0o700
    })
    await mkdir(join(cb.root, 'opencode', 'shared', 'state'), { recursive: true, mode: 0o700 })
    await assertOwnedAccountPathAsync(cb.root, oc.sharedOpenCodeDataHome(cb.root))
    try {
      const snap = await runOpenCodeSharedStoreInWorker({
        op: 'readLegacy',
        legacyDbPath: sourceDb,
        allowConversations: false,
        destDbPath: dbPath
      })
      if (!snap) {
        throw new Error('Could not snapshot OpenCode credential database.')
      }
      return cb.persist(build(snap))
    } catch (error) {
      await oc.removeSharedDbFiles(dbPath)
      throw error
    }
  }
  await assertOwnedAccountPathAsync(cb.root, dbPath)
  const owned = new Set(state.accounts.flatMap((a) => a.credentialIds ?? []))
  return oc.importRowsIntoSharedOpenCodeDb(dbPath, rows, owned, () => cb.persist(build(rows)))
}

export async function selectOrEnrollOpenCodeAccount(
  cb: SharedOpenCodeCallbacks,
  state: ManagedDataAccountsState,
  accountId: string,
  selecting: boolean
): Promise<ManagedDataAccountsState> {
  const target = state.accounts.find((a) => a.id === accountId)
  if (!target) {
    throw new Error('Managed account not found.')
  }
  const dbPath = oc.sharedOpenCodeDatabasePath(cb.root)
  const legacyDb = join(cb.root, 'opencode', target.id.toLowerCase(), 'data/opencode/opencode.db')
  if (oc.isSharedOpenCodeAccount(target)) {
    if (!(await oc.pathExistsAsync(dbPath))) {
      throw new Error('Shared OpenCode credential database is missing.')
    }
    await assertOwnedAccountPathAsync(cb.root, dbPath)
    const { integrations, credentialIds } = target
    await oc.reconcileLegacyAndSharedCredentials(legacyDb, dbPath, integrations, credentialIds)
    const write = selecting
      ? () => cb.persist({ ...state, activeAccountId: target.id })
      : () => state
    return oc.activateSharedOpenCodeCredentials(dbPath, integrations, credentialIds, write)
  }
  const fallback = () => (selecting ? cb.persist({ ...state, activeAccountId: target.id }) : state)
  if (
    !(await oc.pathExistsAsync(legacyDb)) ||
    !oc.compatibleWithSharedOpenCodePool(state, target.integrations)
  ) {
    return fallback()
  }
  let rows: OpenCodeCapturedCredential[] | null
  try {
    await assertOwnedAccountPathAsync(cb.root, legacyDb)
    rows = await runOpenCodeSharedStoreInWorker({ op: 'readLegacy', legacyDbPath: legacyDb })
  } catch {
    return fallback()
  }
  if (!rows) {
    return fallback()
  }
  const [integrations, credentialIds] = [rows.map((r) => r.integrationId), rows.map((r) => r.id)]
  if (!oc.compatibleWithSharedOpenCodePool(state, integrations)) {
    return fallback()
  }
  const enrolled: ManagedDataAccountsState = {
    accounts: state.accounts.map((a) =>
      a.id === target.id ? { ...a, integrations, credentialIds } : a
    ),
    activeAccountId: selecting ? target.id : state.activeAccountId
  }
  if (!(await oc.pathExistsAsync(dbPath))) {
    try {
      await oc.bootstrapSharedOpenCodeFromImport(cb.root, rows, (p) =>
        assertOwnedAccountPathAsync(cb.root, p)
      )
      return cb.persist(enrolled)
    } catch {
      await oc.removeSharedDbFiles(dbPath)
      return fallback()
    }
  }
  await assertOwnedAccountPathAsync(cb.root, dbPath)
  const owned = new Set(
    state.accounts.filter((a) => a.id !== target.id).flatMap((a) => a.credentialIds ?? [])
  )
  return oc.importRowsIntoSharedOpenCodeDb(dbPath, rows, owned, () => cb.persist(enrolled))
}
