import { syncDirectory, renameDurable } from '../../filesystem/durable-file-write'
import { hasSecretStore } from '../../../shared/secure-storage/secret-store'
import { waiting, withProfileLock } from './antigravity-profile-lock'
import assert from 'node:assert/strict'
import { randomUUID, createHash } from 'node:crypto'
import { access, constants, rename, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { writeCredentialFileAtomic } from '../../credentials/integration-credential-file'
import { privateEntry } from '../antigravity-private-file'
import { orderedAntigravityVault } from '../native-account-order'
import * as legacy from '../native-account-store'
import * as codec from '../native-credential-codec'
import * as slots from '../native-credential-slot'
import { parseAntigravityWindowsSnapshot } from '../native-windows-token-decode'
import { metadata, listError, type ProfileAccounts as State } from './antigravity-profile-metadata'
import { profileCredential } from './antigravity-profile-credential'
import * as paths from './antigravity-profile-paths'
import { seedAntigravityProfile } from './antigravity-profile-setup'

export class VaultLockedError extends Error {
  constructor() {
    super('Unlock your keychain or keyring, then try again to use your saved Antigravity accounts.')
  }
}

export const grant = (r: string | null) =>
  r ? createHash('sha256').update(r).digest('hex') : undefined
export const vaultFile = (data: string) => join(data, 'antigravity-accounts', 'vault')
const parse =
  process.platform === 'win32'
    ? parseAntigravityWindowsSnapshot
    : codec.parseAntigravityNativeCredential
export const legacyStore = (data: string) =>
  legacy.createEncryptedAntigravityAccountStore(vaultFile(data), parse)

export class DamagedVault extends Error {
  constructor() {
    super(
      'Your saved Antigravity accounts could not be read. Choose System default or sign in again. The original file was kept.'
    )
  }
}
export { waiting }
const failed = new Map<string, { version?: string; until: number; error?: Error }>()
const checkWritable = (data: string) => access(dirname(vaultFile(data)), constants.W_OK)
export const importError = (data: string, state: State) => listError(state, failed.get(data)?.error)
export async function needsImport(data: string, state: State | null, retry = false) {
  const version = await vaultVersion(data).catch((error) => {
    if (!(error instanceof DamagedVault)) {
      throw error
    }
    failed.set(data, { until: 0, error })
    return state ? null : Promise.reject(error)
  })
  const last = failed.get(data)
  if (retry && last && !last.error && last.version === version) {
    last.until = Date.now() + 60000
    return (await checkWritable(data).catch(() => false)) !== false
  }
  if (version === null) {
    return false
  } else if (retry || !version) {
    failed.delete(data)
  } else if (last && last.version === version && Date.now() < last.until) {
    if (!state && last.error) {
      throw last.error
    }
    return false
  }
  return !state || state.vaultVersion !== version
}
async function vaultVersion(data: string) {
  const path = vaultFile(data)
  const parent = await privateEntry(dirname(path))
  assert(!parent || parent.isDirectory(), new DamagedVault())
  const entry =
    parent &&
    (await privateEntry(path).catch(() => {
      throw new DamagedVault()
    }))
  return entry && [entry.dev, entry.ino, entry.ctimeNs, entry.mtimeNs].join('-')
}

export const discard = (target: string) => rm(staging(target), { force: true, recursive: true })
const staging = (target: string) => join(dirname(target), `.upgrade-${basename(target)}`)
async function stage(data: string, row: legacy.StoredAntigravityAccount) {
  const target = paths.antigravityProfileDir(data, row.id)
  const login = parse(row.credentials)
  const dir = staging(target)
  await discard(target)
  const reservation = await paths.reserveAntigravityProfile(data, homedir())
  await rename(reservation.dir, dir)
  const assertReserved = (path = dir) => reservation.assertReserved(path)
  await seedAntigravityProfile(dir, homedir(), new AbortController().signal, assertReserved)
  return async () => {
    const app = paths.antigravityProfileAppDataDir(dir)
    const name = slots.antigravityTokenFileForSlot(slots.antigravityCredentialSlotOf(login))
    const check = async () => (await assertReserved(), true)
    await writeCredentialFileAtomic(join(app, name), Buffer.from(login.contents), check, true)
    if (login.unified) {
      await assertReserved()
      await writeCredentialFileAtomic(
        join(app, slots.ANTIGRAVITY_UNIFIED_SESSION_FILE),
        Buffer.alloc(0),
        check,
        true
      )
    }
    assert((await profileCredential(dir)).login.contents === login.contents)
    await assertReserved()
    await syncDirectory(app)
    await syncDirectory(dir)
    await renameDurable(dir, target)
    await assertReserved(target)
  }
}
type Commit = (change: (s: State) => Promise<State>) => Promise<State>
export async function clearInterruptedFill(data: string, id: string, tx: Commit) {
  const dir = paths.antigravityProfileDir(data, id)
  return withProfileLock(dirname(dir), dir, () =>
    tx(async (state) => {
      const row = state.byId.get(id)
      if (row?.pending && !row.retiring && !(await paths.pendingCommit(dir, id))) {
        await rm(dir, { force: true, recursive: true })
      }
      return state
    })
  )
}

type Load = () => Promise<State | null>
export async function fillProfile(data: string, id: string, load: Load, tx: Commit) {
  const dir = paths.antigravityProfileDir(data, id)
  await withProfileLock(dirname(dir), dir, async () => {
    const row = (await load())?.byId.get(id)
    if (!row?.pending) {
      return
    }
    assert(hasSecretStore(), waiting)
    const version = await vaultVersion(data)
    const vault = await readVault(data, version)
    const saved = vault.accounts.find((a) => a.id === id)
    assert(saved && version, 'Antigravity login changed.')
    const promote = await stage(data, saved)
    await tx(async (s) => {
      const current = s.byId.get(id)
      assert(current?.pending && !current.retiring && current.updatedAt === row.updatedAt)
      assert.equal(await vaultVersion(data), version, 'Antigravity store changed during setup.')
      await rm(dir, { force: true, recursive: true })
      await promote()
      await paths.assertCommitted(dir)
      const promoted = s.vaultVersion === version ? current : imported(saved, current)
      const accounts = s.accounts.map((a) =>
        a.id === id ? { ...promoted, pending: undefined, importedName: undefined } : a
      )
      return metadata.parse({ ...s, accounts })
    })
    const { profileHooks } = await import('../hook-service.js')
    await profileHooks.afterLogin(data, dir).catch((error: unknown) => {
      console.warn('[antigravity] Could not reconcile profile hooks:', error)
    })
  })
}

export function pendingLogins(data: string, state: State, single = false) {
  let index: Map<string, string> | undefined
  let snapshot: ReturnType<typeof readPending> | undefined
  return async (id: string) => {
    snapshot ??= readPending(data, state)
    try {
      const accounts = (await snapshot)?.accounts ?? []
      if (!single) {
        index ??= new Map(accounts.map((a) => [a.id, a.credentials]))
      }
      const value = index ? index.get(id) : accounts.find((a) => a.id === id)?.credentials
      return value ? parse(value) : undefined
    } catch {
      return undefined
    }
  }
}
async function readPending(data: string, state: State) {
  const version = await vaultVersion(data)
  return version && version === state.vaultVersion ? readVault(data, version) : undefined
}

async function readVault(data: string, key: string | undefined) {
  assert(!key || hasSecretStore(), waiting)
  const last = failed.get(data)
  if (last?.error && last.version === key && Date.now() < last.until) {
    throw last.error
  }
  const vault = await legacyStore(data)
    .read({ upgrade: true })
    .catch((e) => {
      const locked = e instanceof Error && e.message === legacy.PROTECTION_UNAVAILABLE_ERROR
      const error = locked ? new VaultLockedError() : new DamagedVault()
      failed.set(data, { version: key, until: Date.now() + 60000, error })
      throw error
    })
  assert(key === (await vaultVersion(data)), 'Antigravity store changed while reading.')
  if (last?.error) {
    failed.delete(data)
  }
  return vault
}

export async function startingState(data: string, current: State | null, fallback: State | null) {
  if (fallback) {
    return current ?? fallback
  }
  const version = await vaultVersion(data)
  if (current && current.vaultVersion === version) {
    return current
  }
  if (!current) {
    const ptr = paths.antigravityHostPointerPath(data)
    const e = await privateEntry(ptr)
    assert(
      !e || [paths.SYSTEM_DEFAULT, 'sign-in-required'].includes(await paths.readPrivate(ptr, e)),
      'Antigravity account recovery is required.'
    )
  }
  const vault = await readVault(data, version).catch((e) => {
    return current && (e instanceof DamagedVault || e instanceof VaultLockedError)
      ? null
      : Promise.reject(e)
  })
  if (!vault) {
    return current!
  }
  const removed = new Set(current?.removedIds)
  if (vault.accounts.some((a) => removed.has(a.id))) {
    vault.accounts = vault.accounts.filter((a) => !removed.has(a.id))
    vault.selectedAccountId = removed.has(vault.selectedAccountId ?? '')
      ? null
      : vault.selectedAccountId
    if (vault.pendingAutomaticSelection && removed.has(vault.pendingAutomaticSelection)) {
      delete vault.pendingAutomaticSelection
    }
    try {
      await checkWritable(data)
      await legacyStore(data).write(vault, async () =>
        assert.equal(await vaultVersion(data), version)
      )
    } catch {
      failed.set(data, { version, until: Date.now() + 60000 })
      return current!
    }
  }
  const rows = orderedAntigravityVault(vault, true).accounts
  const present = new Map(rows.map((r) => [r.id, r]))
  const accounts: State['accounts'] = []
  for (const a of current?.accounts ?? []) {
    const saved = present.get(a.id)
    if (!a.pending || a.retiring) {
      accounts.push(a)
    } else if (saved) {
      accounts.push(imported(saved, a))
    } else {
      const target = paths.antigravityProfileDir(data, a.id)
      await discard(target)
      await rm(target, { recursive: true, force: true })
    }
  }
  const names = new Set(accounts.map((a) => a.id.toLowerCase()))
  for (const row of rows) {
    if (current?.byId.has(row.id)) {
      continue
    }
    assert(!names.has(row.id.toLowerCase()), 'Conflicting Antigravity folder names.')
    names.add(row.id.toLowerCase())
    accounts.push(imported(row))
  }
  const id = current ? current.selectedAccountId : vault.selectedAccountId
  return metadata.parse({
    ...current,
    revision: randomUUID(),
    accounts,
    vaultVersion: version,
    awaitingImport: undefined,
    selectedAccountId: accounts.some((a) => a.id === id) ? id : null
  })
}

function imported(row: legacy.StoredAntigravityAccount, prior?: State['accounts'][number]) {
  const login = parse(row.credentials)
  return {
    ...row,
    signedOutAt: row.signedOutAt,
    importedName: row.displayName,
    displayName:
      prior && prior.displayName !== prior.importedName ? prior.displayName : row.displayName,
    email: row.email ?? login.identity?.email ?? codec.resolveCredentialEmail(login),
    subject: row.subject ?? login.identity?.subject ?? null,
    grant: grant(login.refreshToken),
    needsReauth: false,
    pending: true as const
  }
}
export const recover = (e: unknown) => {
  if (!(e instanceof DamagedVault || e instanceof VaultLockedError)) {
    throw e
  }
  const revision = randomUUID()
  return metadata.parse({ revision, accounts: [], selectedAccountId: null, awaitingImport: true })
}
