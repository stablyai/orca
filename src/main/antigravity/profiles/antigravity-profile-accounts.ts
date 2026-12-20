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
import { AGY_HOST_SELECTION as sel } from '../agy-account-selection'
import { orderedAntigravityVault } from '../native-account-order'
import { createEncryptedAntigravityAccountStore } from '../native-account-store'
import { parseAntigravityWindowsSnapshot } from '../native-windows-token-decode'
import { readGoogleIdentityClaims } from '../native-credential-codec'
import * as auth from './antigravity-profile-login'
import { profileCredential } from './antigravity-profile-credential'
import * as paths from './antigravity-profile-paths'

const profileGrant = (refresh: string | null) =>
  refresh ? createHash('sha256').update(refresh).digest('hex') : undefined
const METHODS = ['', 'consumer', 'business', 'oauth-personal', 'oauth-business']
function ensure(ok: unknown, message: string): asserts ok {
  if (!ok) {
    throw new Error(message)
  }
}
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
    .transform((s) => ({ ...s, byId: new Map(s.accounts.map((a) => [a.id, a])) }))
    .refine(
      (s) =>
        s.byId.size === s.accounts.length &&
        (s.selectedAccountId === null || s.byId.has(s.selectedAccountId))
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
  const saved = state.byId.get(id)
  ensure(saved && !saved.needsReauth, 'Sign in again to use this Antigravity account.')
  const dir = await paths.requireAntigravityProfile(data, id, userHome)
  await paths.assertCommitted(dir)
  const credential = await profileCredential(dir)
  const { identity, authMethod, refreshToken } = credential.login
  const okSub = identity ? identity.subject === saved.subject : !!saved.grant
  const okGrant = saved.grant === undefined || profileGrant(refreshToken) === saved.grant
  const ok = okSub && authMethod === saved.authMethod && okGrant && METHODS.includes(authMethod)
  ensure(ok, 'Antigravity profile login changed.')
  return credential
}
export function profileAccounts(data = getProfileUserDataPath()) {
  const root = paths.antigravityProfilesRoot(data)
  const [file, lock] = [join(root, '.accounts.json'), join(root, '.accounts')]
  const parse = (e: NonNullable<Awaited<ReturnType<typeof privateEntry>>>) =>
    cache(file, e, async () => metadata.parse(JSON.parse(await paths.readPrivate(file, e, limit))))
  const load = () => privateEntry(file).then((e) => (e ? parse(e) : null))
  async function upgrade() {
    const dir = join(data, 'antigravity-accounts')
    const decode = process.platform === 'win32' ? parseAntigravityWindowsSnapshot : undefined
    try {
      const parent = await privateEntry(dir)
      ensure(!parent || parent.isDirectory(), 'Unsafe vault directory.')
      const legacy = createEncryptedAntigravityAccountStore(join(dir, 'vault'), decode)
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
  async function publish(state: ProfileAccounts, force = false, sync = false) {
    const selected = selectedRow(state)
    const dir = selected ? paths.antigravityProfileDir(data, selected.id) : null
    const wanted = selected?.needsReauth ? 'sign-in-required' : (dir ?? paths.SYSTEM_DEFAULT)
    const pointer = paths.antigravityHostPointerPath(data)
    const matches = async () => {
      const e = await privateEntry(pointer)
      return !!e && (await paths.readPrivate(pointer, e)) === wanted
    }
    if (!force && (await matches())) {
      const key = state.selectedAccountId ?? ''
      if (sync || sel.current() !== key) {
        sel.note(state)
      }
      if (selected && !selected.needsReauth && sel.target() !== key) {
        sel.noteVerifiedLogin(key)
      }
      return
    }
    await paths.writeAntigravityHostPointer(data, dir, { unavailable: selected?.needsReauth })
    ensure(await matches(), 'Incorrect host pointer.')
    sel.note(state)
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
      const [prev, selected] = [existing && selectedRow(existing), selectedRow(state)]
      const invalidate = (existing?.selectedAccountId ?? null) !== state.selectedAccountId
      if (!existing || changed) {
        const json = JSON.stringify({ ...state, byId: undefined })
        ensure(Buffer.byteLength(json) <= limit, 'Account metadata is too large.')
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
      const force = !existing || invalidate || selected?.needsReauth !== prev?.needsReauth
      await publish(state, force, changed).catch((cause: unknown) => {
        throw new auth.ProfilePublicationError('Antigravity pointer publication failed.', { cause })
      })
      if (selected && prev?.id === selected.id && selected.updatedAt !== prev.updatedAt) {
        sel.noteVerifiedLogin(selected.id, { repaired: true })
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
    ensure(!id || expected, 'Antigravity account was removed.')
    return {
      userDataDir: data,
      account: expected,
      inactive: !!id && id !== start.selectedAccountId,
      read: async (key) => account(await read(), key),
      verifyIdentity: async (token, signal) => {
        const url = 'https://openidconnect.googleapis.com/v1/userinfo'
        const headers = { Authorization: `Bearer ${token}` }
        const res = await getMainHttpClient().fetch(url, { headers, signal, redirect: 'error' })
        return res.ok
          ? readGoogleIdentityClaims(await res.json())
          : (res.body?.cancel().then(() => null) ?? null)
      },
      save: async (next, prior) => {
        const { login: grant } = await profileCredential(next.profileDir)
        const dir = paths.antigravityProfileDir(data, next.id)
        const ok =
          next.subject && grant.identity?.subject === next.subject && next.profileDir === dir
        ensure(ok, 'Antigravity login changed before saving.')
        await transaction(async (state) => {
          const fresh =
            state.revision === start.revision && isDeepStrictEqual(account(state, next.id), prior)
          ensure(fresh, 'Antigravity accounts changed.')
          const [old, now] = [state.byId.get(next.id), Date.now()]
          const saved = row.parse({
            ...next,
            authMethod: grant.authMethod,
            grant: profileGrant(grant.refreshToken),
            createdAt: old?.createdAt ?? now,
            updatedAt: Math.max(now, (old?.updatedAt ?? 0) + 1)
          })
          return metadata.parse({
            revision: randomUUID(),
            accounts: [...new Map(state.byId).set(next.id, saved).values()],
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
      const current = id && sel.current() === id && sel.target() === id ? await load() : null
      if (id && current?.selectedAccountId === id) {
        await readManagedLogin(current, id, homedir(), data)
        const p = await paths.readAntigravityHostPointer(data)
        const ok = p.kind === 'managed' && p.accountId === id && (await load()) === current
        if (ok && !(await privateEntry(`${lock}.lock`))) {
          return current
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
    return { state: dir ? await withCredentialLock(dir, run) : await run(), changed }
  }
  return { read, login, select, rebuildPointer: () => transaction(async (state) => state) }
}
export function profileAccountState(state: ProfileAccounts): AntigravityAccountState {
  const selected = selectedRow(state)
  const a = !selected || selected.needsReauth ? null : selected
  return {
    accounts: state.accounts.map(({ grant: _grant, ...summary }) => summary),
    selectedAccountId: state.selectedAccountId,
    activeAccountId: a?.id ?? null,
    currentAccount: a && {
      email: a.email,
      subject: a.subject,
      authMethod: a.authMethod,
      identityKnown: !!a.subject
    }
  }
}
