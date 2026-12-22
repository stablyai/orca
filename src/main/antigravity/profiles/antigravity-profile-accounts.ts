import { InFlightPromiseDedupe } from '../../../shared/concurrency/in-flight-promise-dedupe'
import { createHash, randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import ensure from 'node:assert/strict'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import type { AntigravityAccountState } from '../../../shared/agent-accounts/antigravity/antigravity-account-types'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'
import { accountLedger, retiredIndexes } from './agy-profile-retirement'
import { withCredentialLock } from './antigravity-profile-lock'
import { generationCache, privateEntry } from '../antigravity-private-file'
import { getMainHttpClient } from '../../network/http-client'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { AGY_HOST_SELECTION as sel } from '../agy-account-selection'
import { orderedAntigravityVault } from '../native-account-order'
import { createEncryptedAntigravityAccountStore } from '../native-account-store'
import { parseAntigravityWindowsSnapshot } from '../native-windows-token-decode'
import { readGoogleIdentityClaims } from '../native-credential-codec'
import { probeAgyIsolationCapability as probeAgy } from './agy-isolation-capability'
import * as iso from './agy-isolation-errors'
import * as auth from './antigravity-profile-login'
import { profileCredential } from './antigravity-profile-credential'
import * as paths from './antigravity-profile-paths'

export class ProfileWriteError extends Error {}
const URL = 'https://openidconnect.googleapis.com/v1/userinfo'
const METHODS = ['', 'consumer', 'business', 'oauth-personal', 'oauth-business']
const grant = (r: string | null) => (r ? createHash('sha256').update(r).digest('hex') : undefined)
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
    retiring: z.string().optional(),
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
const evidence = generationCache<[string, number, number][]>()
const repairs = new InFlightPromiseDedupe<ProfileAccounts>(0)
export async function verifyProfileIdentity(token: string, signal: AbortSignal) {
  const headers = { Authorization: `Bearer ${token}` }
  const res = await getMainHttpClient().fetch(URL, { headers, signal, redirect: 'error' })
  return res.ok
    ? readGoogleIdentityClaims(await res.json())
    : (res.body?.cancel().then(() => null) ?? null)
}

export const SIGN_IN_AGAIN = 'Sign in again to use this Antigravity account.'

export async function readManagedLogin(
  state: ProfileAccounts,
  id: string,
  home = homedir(),
  data = getProfileUserDataPath()
) {
  const saved = state.byId.get(id)
  ensure(saved && !saved.needsReauth, SIGN_IN_AGAIN)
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
  const [file, lock] = [join(root, '.accounts.json'), join(root, '.locks', 'accounts')]
  const parse = (e: NonNullable<Awaited<ReturnType<typeof privateEntry>>>) =>
    cache(file, e, async () => metadata.parse(JSON.parse(await paths.readPrivate(file, e, limit))))
  const load = () => privateEntry(file).then((e) => (e ? parse(e) : null))
  const writePtr = (d: string | null, u?: boolean) =>
    paths.writeAntigravityHostPointer(data, d, { unavailable: u })
  const signedOut = async (): Promise<[string, number, number][]> =>
    (await privateEntry(join(root, '.locks'))) ? accountLedger(root, ledgerAt) : []
  async function ledgerAt(ledger: string, state?: ProfileAccounts, id?: string, at = 0) {
    const e = await privateEntry(ledger)
    const parse = async () => {
      const rows = JSON.parse(await paths.readPrivate(ledger, e!, limit))
      return z.array(z.tuple([z.string(), z.number(), z.number()])).parse(rows)
    }
    const old = e ? await evidence(ledger, e, parse) : []
    const next = state ? old.filter(([k, t]) => state.byId.get(k)?.updatedAt === t) : old
    const index = next.findIndex(([key]) => key === id)
    if (state && id && at > (next[index]?.[2] ?? -1)) {
      next[index === -1 ? next.length : index] = [id, state.byId.get(id)!.updatedAt, at]
    }
    const write = () =>
      writeFileDurable(durableWriteTempPath(ledger), ledger, JSON.stringify(next), 0o600)
    await (!isDeepStrictEqual(old, next) && write())
    return next
  }
  async function upgrade() {
    const dir = join(data, 'antigravity-accounts')
    const decode = process.platform === 'win32' ? parseAntigravityWindowsSnapshot : undefined
    try {
      ensure((await paths.readAntigravityHostPointer(data)).kind === 'system-default')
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
  async function locked<T>(run: (ledger: string) => Promise<T>, home = homedir()) {
    await paths.profileContext(data, home)
    await paths.privateDirectory(root, true)
    return accountLedger(root, run, true)
  }
  type Change<T> = (s: ProfileAccounts, ledger: string) => Promise<T>
  async function tx(change?: Change<ProfileAccounts>, quiet = false) {
    return locked(async (ledger) => {
      await paths.profileDirectoryIdentity(root)
      const existing = await load()
      if (existing && !change) {
        return existing
      }
      const [before, prev] = [existing ?? (await upgrade()), existing && selectedRow(existing)]
      const state = change ? await change(before, ledger) : before
      const [changed, selected] = [state !== before, selectedRow(state)]
      const invalidate = (existing?.selectedAccountId ?? null) !== state.selectedAccountId
      if (!existing || changed) {
        try {
          const json = JSON.stringify({ ...state, byId: undefined })
          ensure(Buffer.byteLength(json) <= limit, 'Account metadata is too large.')
          await (invalidate ? writePtr(null, true) : 0)
          await paths.profileDirectoryIdentity(root)
          await writeFileDurable(durableWriteTempPath(file), file, json, 0o600)
          retiredIndexes.get(root)?.inFlight.clear()
        } catch (error) {
          const restore = invalidate && existing
          await (restore ? publish(restore).catch(() => sel.note(restore)) : undefined)
          throw new ProfileWriteError(String(error), { cause: error })
        }
      }
      await (changed && ledgerAt(ledger, state).catch(() => undefined))
      const force = !existing || invalidate || selected?.needsReauth !== prev?.needsReauth
      if (quiet && !force) {
        return (changed && sel.note(state), state)
      }
      const publication = publish(state, force, changed)
      const retry = () => (sel.note(state), publish(state))
      await (changed ? publication.catch(retry) : publication).catch((cause: unknown) => {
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
    ensure(!id || (expected && !start.byId.get(id)?.retiring), 'Antigravity account was removed.')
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
  type Edit = Partial<Pick<ProfileAccounts, 'accounts' | 'selectedAccountId'>>
  function edit(change: (s: ProfileAccounts) => Edit | undefined) {
    return tx(async (state) => {
      const updates = change(state)
      return updates ? metadata.parse({ ...state, ...updates, revision: randomUUID() }) : state
    }, true)
  }
  async function select(id: string | null, before?: Change<void>, agy?: iso.AgyTarget) {
    let changed = false
    const { halt, checkCap } = await iso.prepareAgySelection(probeAgy, file, id, agy)
    const check = async (s: ProfileAccounts) =>
      checkCap && checkCap((await readManagedLogin(s, id!, homedir(), data)).login.unified)
    const run = async () => {
      // A read-only repeat avoids invalidating the root listing with a transient lock file.
      const k = id ?? ''
      const cur = !halt() && !before && sel.current() === k && sel.target() === k && (await load())
      if (cur && cur.selectedAccountId === id) {
        await check(cur)
        const p = halt() ? null : await paths.readAntigravityHostPointer(data)
        const ok = p?.kind === 'managed' ? p.accountId === id : !id && p?.kind === 'system-default'
        const live = ok && (id !== null || !!(await privateEntry(ptr))) && (await load()) === cur
        if (live && !(await privateEntry(`${lock}.lock`))) {
          return cur
        }
      }
      return halt()
        ? read()
        : tx(async (s, ledger) => {
            await (!halt() && check(s))
            await (!halt() && before?.(s, ledger))
            changed = !halt() && id !== s.selectedAccountId
            return changed ? { ...s, selectedAccountId: id, revision: randomUUID() } : s
          })
    }
    const dir = id && !halt() ? await paths.requireAntigravityProfile(data, id, homedir()) : null
    return { state: dir ? await withCredentialLock(dir, run) : await run(), changed }
  }
  const rebuildPointer = () => repairs.run(file, () => tx(async (state) => state))
  const index = { locked, load, publish, root, ptr }
  return { read, login, edit, select, signedOut, ledgerAt, rebuildPointer, ...index }
}
export function profileAccountState(state: ProfileAccounts): AntigravityAccountState {
  const s = selectedRow(state)
  const a = !s || s.needsReauth ? null : s
  return {
    accounts: state.accounts.map(({ grant: _g, retiring: _r, ...row }) => row),
    selectedAccountId: state.selectedAccountId,
    activeAccountId: a?.id ?? null,
    profileAccounts: true,
    currentAccount: a && {
      email: a.email,
      subject: a.subject,
      authMethod: a.authMethod,
      identityKnown: !!a.subject
    }
  }
}
