import { InFlightPromiseDedupe } from '../../../shared/concurrency/in-flight-promise-dedupe'
import { createHash, randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import type { AntigravityAccountState } from '../../../shared/agent-accounts/antigravity/antigravity-account-types'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'
import { withProfileLock, withCredentialLock } from './antigravity-profile-lock'
import { generationCache, privateEntry } from '../antigravity-private-file'
import { getMainHttpClient } from '../../network/http-client'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { AGY_HOST_SELECTION } from '../agy-account-selection'
import { orderedAntigravityVault } from '../native-account-order'
import { createEncryptedAntigravityAccountStore } from '../native-account-store'
import { parseAntigravityWindowsSnapshot } from '../native-windows-token-decode'
import { readGoogleIdentityClaims } from '../native-credential-codec'
import * as auth from './antigravity-profile-login'
import { profileCredential } from './antigravity-profile-credential'
import * as paths from './antigravity-profile-paths'

const profileGrant = (refresh: string | null) =>
  refresh ? createHash('sha256').update(refresh).digest('hex') : undefined

const row = lazyZodSchema(() =>
  z.object({
    id: z.string().refine(paths.isValidAntigravityAccountId),
    email: z.string().nullable(),
    subject: z.string().nullable(),
    displayName: z.string().optional(),
    createdAt: z.number(),
    updatedAt: z.number(),
    authMethod: z.string(),
    needsReauth: z.boolean(),
    grant: z.string().optional()
  })
)
const metadata = lazyZodSchema(() =>
  z
    .object({
      revision: z.string().min(1),
      accounts: z.array(row),
      selectedAccountId: z.string().nullable()
    })
    .transform((state) => ({ ...state, byId: new Map(state.accounts.map((a) => [a.id, a])) }))
    .refine(
      ({ accounts, byId, selectedAccountId: id }) =>
        byId.size === accounts.length && (id === null || byId.has(id))
    )
)
export type ProfileAccounts = z.infer<typeof metadata>
export const selectedRow = (state: ProfileAccounts) => state.byId.get(state.selectedAccountId ?? '')
const cache = generationCache<ProfileAccounts>()
const cold = new InFlightPromiseDedupe<ProfileAccounts>(0)
const limit = 4 * 1024 * 1024

export async function readManagedLogin(
  state: ProfileAccounts,
  id: string,
  userHome = homedir(),
  data = getProfileUserDataPath()
) {
  const row = state.byId.get(id)
  if (!row || row.needsReauth) {
    throw new Error('Sign in again to use this Antigravity account.')
  }
  const dir = await paths.requireAntigravityProfile(data, id, userHome)
  await paths.assertCommitted(dir)
  const credential = await profileCredential(dir)
  const { login } = credential
  if (
    (login.identity ? login.identity.subject !== row.subject : !row.grant) ||
    login.authMethod !== row.authMethod ||
    (row.grant !== undefined && profileGrant(login.refreshToken) !== row.grant) ||
    !['', 'consumer', 'business', 'oauth-personal', 'oauth-business'].includes(login.authMethod)
  ) {
    throw new Error('Antigravity profile login changed.')
  }
  return credential
}
export function profileAccounts(data = getProfileUserDataPath()) {
  const root = paths.antigravityProfilesRoot(data)
  const file = join(root, '.accounts.json')
  const lock = join(root, '.accounts')
  async function load() {
    const entry = await privateEntry(file)
    if (!entry) {
      return null
    }
    return cache(file, entry, async () =>
      metadata.parse(JSON.parse(await paths.readPrivate(file, entry, limit)))
    )
  }
  async function upgrade() {
    const legacy = createEncryptedAntigravityAccountStore(
      join(data, 'antigravity-accounts', 'vault'),
      process.platform === 'win32' ? parseAntigravityWindowsSnapshot : undefined
    )
    try {
      const parent = await privateEntry(join(data, 'antigravity-accounts'))
      if (parent && !parent.isDirectory()) {
        throw new Error('Unsafe vault directory.')
      }
      const vault = orderedAntigravityVault(await legacy.read({ upgrade: true }), true)
      return metadata.parse({
        revision: randomUUID(),
        selectedAccountId: vault.selectedAccountId,
        accounts: vault.accounts.map((a) => ({ ...a, grant: undefined, needsReauth: true }))
      })
    } catch {
      throw new Error('Antigravity account recovery is required. The original vault was preserved.')
    }
  }
  async function publish(state: ProfileAccounts, force = false) {
    const selected = selectedRow(state)
    const dir = selected ? paths.antigravityProfileDir(data, selected.id) : null
    const wanted = selected?.needsReauth ? 'sign-in-required' : (dir ?? paths.SYSTEM_DEFAULT)
    const pointer = paths.antigravityHostPointerPath(data)
    const matches = async () => {
      const entry = await privateEntry(pointer)
      return entry && (await paths.readPrivate(pointer, entry)) === wanted
    }
    if (!force && (await matches())) {
      const key = state.selectedAccountId ?? ''
      if (AGY_HOST_SELECTION.current() !== key) {
        AGY_HOST_SELECTION.note(state)
      }
      if (selected && !selected.needsReauth && AGY_HOST_SELECTION.target() !== key) {
        AGY_HOST_SELECTION.noteVerifiedLogin(key)
      }
      return
    }
    await paths.writeAntigravityHostPointer(data, dir, { unavailable: selected?.needsReauth })
    if (!(await matches())) {
      throw new Error('Incorrect host pointer.')
    }
    AGY_HOST_SELECTION.note(state)
  }
  async function transaction(change?: (s: ProfileAccounts) => Promise<ProfileAccounts>) {
    await paths.profileContext(data)
    await paths.privateDirectory(root, true)
    return withProfileLock(root, lock, async () => {
      await paths.profileDirectoryIdentity(root)
      const existing = await load()
      if (existing && !change) {
        return existing
      }
      const before = existing ?? (await upgrade())
      const state = change ? await change(before) : before
      const changed = state !== before
      if (!existing || changed) {
        const { byId: _index, ...stored } = state
        const json = JSON.stringify(stored)
        if (Buffer.byteLength(json) > limit) {
          throw new Error('Account metadata is too large.')
        }
        const invalidate = (existing?.selectedAccountId ?? null) !== state.selectedAccountId
        if (invalidate) {
          await paths.writeAntigravityHostPointer(data, null, { unavailable: true })
        }
        try {
          await paths.profileDirectoryIdentity(root)
          await writeFileDurable(durableWriteTempPath(file), file, json, 0o600)
        } catch (error) {
          if (invalidate && existing) {
            await publish(existing)
          }
          throw error
        }
      }
      await publish(state, !existing || changed).catch((cause: unknown) => {
        throw new auth.ProfilePublicationError('Antigravity pointer publication failed.', { cause })
      })
      const selected = selectedRow(state)
      const prev = existing && selectedRow(existing)
      if (selected && prev?.id === selected.id && selected.updatedAt !== prev.updatedAt) {
        AGY_HOST_SELECTION.noteVerifiedLogin(selected.id, { repaired: true })
      }
      return state
    })
  }
  async function read() {
    await paths.profileContext(data)
    return (await load()) ?? cold.run(file, () => transaction())
  }
  const account = (state: ProfileAccounts, id: string) => {
    const a = state.byId.get(id)
    const base = a && auth.disconnectedAntigravityAccount(data, a)
    return base && { ...base, needsReauth: a.needsReauth, updatedAt: a.updatedAt }
  }
  async function login(id?: string): Promise<auth.ProfileLogin> {
    const start = await read()
    const expected = id ? account(start, id) : undefined
    if (id && !expected) {
      throw new Error('Antigravity account was removed.')
    }
    return {
      userDataDir: data,
      account: expected,
      inactive: !!id && id !== start.selectedAccountId,
      read: async (key) => account(await read(), key),
      verifyIdentity: async (token, signal) => {
        const url = 'https://openidconnect.googleapis.com/v1/userinfo'
        const headers = { Authorization: `Bearer ${token}` }
        const client = getMainHttpClient()
        const response = await client.fetch(url, { headers, signal, redirect: 'error' })
        if (!response.ok) {
          await response.body?.cancel()
          return null
        }
        return readGoogleIdentityClaims(await response.json())
      },
      save: async (next, prior) => {
        const { login: grant } = await profileCredential(next.profileDir)
        if (
          !next.subject ||
          grant.identity?.subject !== next.subject ||
          next.profileDir !== paths.antigravityProfileDir(data, next.id)
        ) {
          throw new Error('Antigravity login changed before saving.')
        }
        await transaction(async (state) => {
          if (
            state.revision !== start.revision ||
            !isDeepStrictEqual(account(state, next.id), prior)
          ) {
            throw new Error('Antigravity accounts changed.')
          }
          const old = state.byId.get(next.id)
          const now = Date.now()
          const saved = row.parse({
            ...next,
            authMethod: grant.authMethod,
            grant: profileGrant(grant.refreshToken),
            createdAt: old?.createdAt ?? now,
            updatedAt: Math.max(now, (old?.updatedAt ?? 0) + 1)
          })
          const accounts = new Map(state.byId).set(next.id, saved)
          return metadata.parse({
            revision: randomUUID(),
            accounts: [...accounts.values()],
            selectedAccountId: old ? state.selectedAccountId : next.id
          })
        })
      }
    }
  }
  async function select(id: string | null) {
    let changed = false
    const run = async () => {
      // A read-only repeat avoids invalidating the root listing with a transient lock file.
      if (id && AGY_HOST_SELECTION.current() === id && AGY_HOST_SELECTION.target() === id) {
        const current = await load()
        if (current?.selectedAccountId === id) {
          await readManagedLogin(current, id, homedir(), data)
          const pointer = await paths.readAntigravityHostPointer(data)
          if (
            pointer.kind === 'managed' &&
            pointer.accountId === id &&
            (await load()) === current &&
            !(await privateEntry(`${lock}.lock`))
          ) {
            return current
          }
        }
      }
      return transaction(async (state) => {
        if (id !== null) {
          await readManagedLogin(state, id, homedir(), data)
        }
        changed = id !== state.selectedAccountId
        return changed ? { ...state, selectedAccountId: id, revision: randomUUID() } : state
      })
    }
    const dir = id === null ? null : await paths.requireAntigravityProfile(data, id, homedir())
    const state = dir ? await withCredentialLock(dir, run) : await run()
    return { state, changed }
  }
  return { read, login, select, rebuildPointer: () => transaction(async (state) => state) }
}

export function profileAccountState(state: ProfileAccounts): AntigravityAccountState {
  const selected = selectedRow(state)
  const active = selected?.needsReauth ? null : selected
  const current = ({ email, subject, authMethod }: z.infer<typeof row>) => ({
    email,
    subject,
    authMethod,
    identityKnown: !!subject
  })
  return {
    accounts: state.accounts.map(({ grant: _grant, ...summary }) => summary),
    selectedAccountId: state.selectedAccountId,
    activeAccountId: active?.id ?? null,
    currentAccount: active ? current(active) : null
  }
}
