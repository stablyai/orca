import { prepareProfileHooks } from './agy-profile-hooks'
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

const URL = 'https://openidconnect.googleapis.com/v1/userinfo'
const METHODS = ['', 'consumer', 'business', 'oauth-personal', 'oauth-business']
const grant = (r: string | null) => (r ? createHash('sha256').update(r).digest('hex') : undefined)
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
      selectedAccountId: z.string().min(1).nullable()
    })
    .transform((s) => ({ ...s, byId: new Map(s.accounts.map((a) => [a.id, a])) }))
    .refine(
      ({ accounts, byId, selectedAccountId: id }) =>
        byId.size === accounts.length && (id === null || byId.has(id))
    )
)
export type ProfileAccounts = z.infer<typeof metadata>
export const selectedRow = (s: ProfileAccounts) => s.byId.get(s.selectedAccountId ?? '')
const cache = generationCache<ProfileAccounts>()
const cold = new InFlightPromiseDedupe<ProfileAccounts>(0)
const limit = 4 * 1024 * 1024

export async function verifyProfileIdentity(token: string, signal: AbortSignal) {
  const headers = { Authorization: `Bearer ${token}` }
  const res = await getMainHttpClient().fetch(URL, { headers, signal, redirect: 'error' })
  return res.ok
    ? readGoogleIdentityClaims(await res.json())
    : (res.body?.cancel().then(() => null) ?? null)
}

export async function readManagedLogin(
  state: ProfileAccounts,
  id: string,
  home = homedir(),
  data = getProfileUserDataPath()
) {
  const saved = state.byId.get(id)
  ensure(saved && !saved.needsReauth, 'Sign in again to use this Antigravity account.')
  const dir = await paths.requireAntigravityProfile(data, id, home)
  await paths.assertCommitted(dir)
  const cred = await profileCredential(dir)
  const { identity: idn, authMethod: m, refreshToken: rt } = cred.login
  const okSub = idn ? idn.subject === saved.subject : !!saved.grant
  const okGrant = saved.grant === undefined || grant(rt) === saved.grant
  const ok = okSub && m === saved.authMethod && okGrant && METHODS.includes(m)
  return (ensure(ok, 'Antigravity profile login changed.'), cred)
}
export function profileAccounts(data = getProfileUserDataPath()) {
  const [root, ptr] = [paths.antigravityProfilesRoot(data), paths.antigravityHostPointerPath(data)]
  const [file, lock] = [join(root, '.accounts.json'), join(root, '.accounts')]
  const parse = (e: NonNullable<Awaited<ReturnType<typeof privateEntry>>>) =>
    cache(file, e, async () => metadata.parse(JSON.parse(await paths.readPrivate(file, e, limit))))
  const load = () => privateEntry(file).then((e) => (e ? parse(e) : null))
  const writePtr = (d: string | null, u?: boolean) =>
    paths.writeAntigravityHostPointer(data, d, { unavailable: u })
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
    const [selected, key] = [selectedRow(state), state.selectedAccountId ?? '']
    const dir = selected ? paths.antigravityProfileDir(data, selected.id) : null
    const wanted = selected?.needsReauth ? 'sign-in-required' : (dir ?? paths.SYSTEM_DEFAULT)
    const matches = async (repair = false) => {
      const e = await privateEntry(ptr)
      const onErr = (x: unknown) => (repair && x instanceof TypeError ? null : Promise.reject(x))
      return !!e && (await paths.readPrivate(ptr, e).catch(onErr)) === wanted
    }
    if (!force && (await matches(true))) {
      const active = selected && !selected.needsReauth
      if (dir && active) {
        await paths.privateDirectory(dir, false)
        await paths.privateDirectory(paths.antigravityProfileAppDataDir(dir), false)
      }
      return void (
        (sync || sel.current() !== key) && sel.note(state),
        active && sel.target() !== key && sel.noteVerifiedLogin(key)
      )
    }
    await writePtr(dir, selected?.needsReauth)
    ensure(await matches(), 'Incorrect host pointer.')
    sel.note(state)
  }
  async function tx(
    change?: (s: ProfileAccounts) => Promise<ProfileAccounts>,
    metadataOnly = false
  ) {
    await paths.profileContext(data)
    await paths.privateDirectory(root, true)
    return withProfileLock(root, lock, async () => {
      await paths.profileDirectoryIdentity(root)
      const existing = await load()
      if (existing && !change) {
        return existing
      }
      const [before, prev] = [existing ?? (await upgrade()), existing && selectedRow(existing)]
      const state = change ? await change(before) : before
      const [changed, selected] = [state !== before, selectedRow(state)]
      const invalidate = (existing?.selectedAccountId ?? null) !== state.selectedAccountId
      if (!existing || changed) {
        const json = JSON.stringify({ ...state, byId: undefined })
        ensure(Buffer.byteLength(json) <= limit, 'Account metadata is too large.')
        await (invalidate ? writePtr(null, true) : 0)
        try {
          await paths.profileDirectoryIdentity(root)
          await writeFileDurable(durableWriteTempPath(file), file, json, 0o600)
        } catch (error) {
          await (invalidate && existing ? publish(existing) : 0)
          throw error
        }
      }
      const force = !existing || invalidate || selected?.needsReauth !== prev?.needsReauth
      if (metadataOnly && !force) {
        if (changed) {
          sel.note(state)
        }
        return state
      }
      await publish(state, force, changed).catch((cause: unknown) => {
        throw new auth.ProfilePublicationError('Antigravity pointer publication failed.', { cause })
      })
      const repaired = selected && prev?.id === selected.id && selected.updatedAt !== prev.updatedAt
      return (repaired && sel.noteVerifiedLogin(selected.id, { repaired: true }), state)
    })
  }
  const read = async () => (await paths.profileContext(data), (await load()) ?? cold.run(file, tx))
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
      verifyIdentity: verifyProfileIdentity,
      save: async (next, prior) => {
        const { login: g } = await profileCredential(next.profileDir)
        const dir = paths.antigravityProfileDir(data, next.id)
        const ok = next.subject && g.identity?.subject === next.subject && next.profileDir === dir
        ensure(ok, 'Antigravity login changed before saving.')
        await prepareProfileHooks(dir)
        await tx(async (state) => {
          const ok =
            state.revision === start.revision && isDeepStrictEqual(account(state, next.id), prior)
          ensure(ok, 'Antigravity accounts changed.')
          const [old, now] = [state.byId.get(next.id), Date.now()]
          const saved = row.parse({
            ...next,
            authMethod: g.authMethod,
            grant: grant(g.refreshToken),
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
  async function edit(
    change: (
      s: ProfileAccounts
    ) => Partial<Pick<ProfileAccounts, 'accounts' | 'selectedAccountId'>> | undefined
  ) {
    return tx(async (state) => {
      const updates = change(state)
      return updates ? metadata.parse({ ...state, ...updates, revision: randomUUID() }) : state
    }, true)
  }
  async function select(id: string | null, beforeCommit?: (s: ProfileAccounts) => Promise<void>) {
    let changed = false
    const run = async () => {
      // A read-only repeat avoids invalidating the root listing with a transient lock file.
      const key = id ?? ''
      const cur =
        !beforeCommit && sel.current() === key && sel.target() === key ? await load() : null
      if (cur && cur.selectedAccountId === id) {
        await (id === null ? 0 : readManagedLogin(cur, id, homedir(), data))
        const p = await paths.readAntigravityHostPointer(data)
        const ok = p.kind === 'managed' ? p.accountId === id : !id && p.kind === 'system-default'
        const live = ok && (id !== null || !!(await privateEntry(ptr))) && (await load()) === cur
        if (live && !(await privateEntry(`${lock}.lock`))) {
          return cur
        }
      }
      return tx(async (state) => {
        await (id === null ? 0 : readManagedLogin(state, id, homedir(), data))
        await beforeCommit?.(state)
        changed = id !== state.selectedAccountId
        return changed ? { ...state, selectedAccountId: id, revision: randomUUID() } : state
      })
    }
    const dir = id === null ? null : await paths.requireAntigravityProfile(data, id, homedir())
    return { state: dir ? await withCredentialLock(dir, run) : await run(), changed }
  }
  return { read, login, edit, select, rebuildPointer: () => tx(async (state) => state) }
}
export function profileAccountState(state: ProfileAccounts): AntigravityAccountState {
  const s = selectedRow(state)
  const a = !s || s.needsReauth ? null : s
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
