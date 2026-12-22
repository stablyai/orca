import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { rename, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { writeCredentialFileAtomic } from '../../credentials/integration-credential-file'
import { privateEntry } from '../antigravity-private-file'
import { orderedAntigravityVault } from '../native-account-order'
import {
  createEncryptedAntigravityAccountStore,
  PROTECTION_UNAVAILABLE_ERROR,
  type StoredAntigravityAccount
} from '../native-account-store'
import {
  parseAntigravityNativeCredential,
  resolveCredentialEmail
} from '../native-credential-codec'
import * as slots from '../native-credential-slot'
import { parseAntigravityWindowsSnapshot } from '../native-windows-token-decode'
import type { ProfileAccounts } from './antigravity-profile-metadata'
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
  process.platform === 'win32' ? parseAntigravityWindowsSnapshot : parseAntigravityNativeCredential
export const legacyStore = (data: string) =>
  createEncryptedAntigravityAccountStore(vaultFile(data), parse)

export async function needsImport(data: string, state: ProfileAccounts) {
  const version = await vaultVersion(data)
  return version && state.vaultVersion !== version
}
async function vaultVersion(data: string) {
  const path = vaultFile(data)
  const parent = await privateEntry(dirname(path))
  assert(!parent || parent.isDirectory(), 'Unsafe vault directory.')
  const entry = parent && (await privateEntry(path))
  return entry && [entry.dev, entry.ino, entry.ctimeNs, entry.mtimeNs].join('-')
}

async function stage(data: string, row: StoredAntigravityAccount) {
  const target = paths.antigravityProfileDir(data, row.id)
  const login = parse(row.credentials)
  const matches = async (dir: string) => {
    await paths.assertCommitted(dir)
    return (await profileCredential(dir)).login.contents === login.contents
  }
  if (await privateEntry(target)) {
    if (await matches(target).catch(() => false)) {
      return login
    }
    await rm(target, { recursive: true, force: true })
  }
  const dir = join(dirname(target), `.upgrade-${row.id}`)
  await rm(dir, { force: true, recursive: true })
  const reservation = await paths.reserveAntigravityProfile(data, homedir())
  await rename(reservation.dir, dir)
  const assertReserved = (path = dir) => reservation.assertReserved(path)
  try {
    await seedAntigravityProfile(
      dir,
      homedir(),
      new AbortController().signal,
      assertReserved,
      undefined,
      true
    )
    const app = paths.antigravityProfileAppDataDir(dir)
    const file = join(
      app,
      slots.antigravityTokenFileForSlot(slots.antigravityCredentialSlotOf(login))
    )
    await assertReserved()
    await writeCredentialFileAtomic(
      file,
      Buffer.from(login.contents),
      async () => {
        await assertReserved()
        return true
      },
      true
    )
    if (login.unified) {
      await assertReserved()
      await slots.writeUnifiedSessionFlag(join(app, slots.ANTIGRAVITY_UNIFIED_SESSION_FILE))
    }
    assert(await matches(dir))
    await assertReserved()
    await rename(dir, target)
    await assertReserved(target)
    return login
  } catch (error) {
    await assertReserved()
      .then(() => rm(dir, { recursive: true, force: true }))
      .catch(() => {})
    throw error
  }
}

export async function upgrade(data: string, current: ProfileAccounts | null) {
  try {
    const version = await vaultVersion(data)
    if (current && (!version || version === current.vaultVersion)) {
      return current
    }
    if (!current) {
      const ptr = paths.antigravityHostPointerPath(data)
      const entry = await privateEntry(ptr)
      assert(
        !entry ||
          [paths.SYSTEM_DEFAULT, 'sign-in-required'].includes(await paths.readPrivate(ptr, entry))
      )
    }
    const vault = orderedAntigravityVault(await legacyStore(data).read({ upgrade: true }), true)
    const accounts = [...(current?.accounts ?? [])]
    const migratedIds = new Set(current?.migratedIds)
    const names = new Set(accounts.map((a) => a.id.toLowerCase()))
    for (const row of vault.accounts) {
      if (migratedIds.has(row.id) || current?.removedIds?.includes(row.id)) {
        continue
      }
      migratedIds.add(row.id)
      if (current?.byId.has(row.id)) {
        continue
      }
      assert(!names.has(row.id.toLowerCase()), 'Conflicting Antigravity folder names.')
      names.add(row.id.toLowerCase())
      const login = await stage(data, row)
      accounts.push({
        ...row,
        email: row.email ?? login.identity?.email ?? resolveCredentialEmail(login),
        subject: row.subject ?? login.identity?.subject ?? null,
        grant: grant(login.refreshToken),
        needsReauth: false
      })
    }
    return {
      ...current,
      accounts,
      vaultVersion: version,
      migratedIds: [...migratedIds],
      selectedAccountId: current ? current.selectedAccountId : vault.selectedAccountId
    }
  } catch (error) {
    if (error instanceof Error && error.message === PROTECTION_UNAVAILABLE_ERROR) {
      if (current) {
        return current
      }
      throw new VaultLockedError()
    }
    throw new Error('Antigravity account recovery is required. The original vault was preserved.', {
      cause: error
    })
  }
}
