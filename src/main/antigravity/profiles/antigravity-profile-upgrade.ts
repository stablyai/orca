import { hasSecretStore } from '../../../shared/secure-storage/secret-store'
import { withProfileLock } from './antigravity-profile-lock'
import assert from 'node:assert/strict'
import { randomUUID, createHash } from 'node:crypto'
import { rename, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { writeCredentialFileAtomic } from '../../credentials/integration-credential-file'
import { privateEntry } from '../antigravity-private-file'
import { orderedAntigravityVault } from '../native-account-order'
import * as legacy from '../native-account-store'
import * as codec from '../native-credential-codec'
import * as slots from '../native-credential-slot'
import { parseAntigravityWindowsSnapshot } from '../native-windows-token-decode'
import { metadata, type ProfileAccounts } from './antigravity-profile-metadata'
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
  constructor(selected = false) {
    const action = selected ? ' Choose System default or sign in again.' : ''
    super(`Your saved Antigravity accounts could not be read.${action} The original file was kept.`)
  }
}
export const waiting = 'Open Orca to finish updating your Antigravity accounts.'
const failed = new Map<string, { version?: string; until: number; error: Error }>()
export async function needsImport(data: string, state: ProfileAccounts | null, retry = false) {
  const version = await vaultVersion(data).catch((e) =>
    state && e instanceof DamagedVault ? state.vaultVersion : Promise.reject(e)
  )
  const last = failed.get(data)
  if (retry) {
    failed.delete(data)
  } else if (last && last.version === version && Date.now() < last.until) {
    if (!state) {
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
      await slots.writeUnifiedSessionFlag(join(app, slots.ANTIGRAVITY_UNIFIED_SESSION_FILE))
    }
    assert((await profileCredential(dir)).login.contents === login.contents)
    await assertReserved()
    await rename(dir, target)
    await assertReserved(target)
  }
}
type State = ProfileAccounts
type Commit = (change: (s: State) => Promise<State>) => Promise<State>
export async function fillProfile(
  data: string,
  id: string,
  load: () => Promise<State | null>,
  tx: Commit,
  retry: boolean
) {
  const dir = paths.antigravityProfileDir(data, id)
  await withProfileLock(dirname(dir), dir, async () => {
    const row = (await load())?.byId.get(id)
    if (!row?.pending) {
      return
    }
    assert(hasSecretStore(), waiting)
    let promote: Awaited<ReturnType<typeof stage>> | undefined
    if (!(await privateEntry(dir))) {
      const vault = await vaultVersion(data)
        .then((key) => readVault(data, key, retry))
        .catch((e) => {
          throw e instanceof DamagedVault ? new DamagedVault(true) : e
        })
      const saved = vault.accounts.find((a) => a.id === id)
      const same =
        (!saved?.subject || saved.subject === row.subject) &&
        (!saved?.email || saved.email.toLowerCase() === row.email?.toLowerCase())
      assert(saved && same && saved.authMethod === row.authMethod, 'Antigravity login changed.')
      promote = await stage(data, saved)
    }
    await tx(async (s) => {
      const current = s.byId.get(id)
      assert(current?.pending && !current.retiring && current.updatedAt === row.updatedAt)
      await promote?.()
      await paths.assertCommitted(dir)
      if (!promote) {
        const { login } = await profileCredential(dir)
        assert(login.authMethod === row.authMethod && grant(login.refreshToken) === row.grant)
      }
      const accounts = s.accounts.map((a) => (a.id === id ? { ...a, pending: undefined } : a))
      return metadata.parse({ ...s, accounts })
    })
  })
}

async function readVault(data: string, key: string | undefined, retry = false) {
  assert(!key || hasSecretStore(), waiting)
  const last = failed.get(data)
  if (!retry && last && last.version === key && Date.now() < last.until) {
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
  failed.delete(data)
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
    await legacyStore(data).write(vault, async () =>
      assert.equal(await vaultVersion(data), version)
    )
  }
  const rows = orderedAntigravityVault(vault, true).accounts
  const present = new Set(rows.map((r) => r.id))
  const accounts: State['accounts'] = []
  for (const a of current?.accounts ?? []) {
    if (a.pending && !present.has(a.id)) {
      const target = paths.antigravityProfileDir(data, a.id)
      if (!(await privateEntry(target))) {
        await discard(target)
        continue
      }
    }
    accounts.push(a)
  }
  const names = new Set(accounts.map((a) => a.id.toLowerCase()))
  for (const row of rows) {
    if (current?.byId.has(row.id)) {
      continue
    }
    assert(!names.has(row.id.toLowerCase()), 'Conflicting Antigravity folder names.')
    names.add(row.id.toLowerCase())
    const login = parse(row.credentials)
    accounts.push({
      ...row,
      email: row.email ?? login.identity?.email ?? codec.resolveCredentialEmail(login),
      subject: row.subject ?? login.identity?.subject ?? null,
      grant: grant(login.refreshToken),
      needsReauth: false,
      pending: true
    })
  }
  const id = current ? current.selectedAccountId : vault.selectedAccountId
  return metadata.parse({
    ...current,
    revision: randomUUID(),
    accounts,
    vaultVersion: version,
    selectedAccountId: accounts.some((a) => a.id === id) ? id : null
  })
}
