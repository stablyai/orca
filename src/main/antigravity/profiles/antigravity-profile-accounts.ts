import { InFlightPromiseDedupe } from '../../../shared/concurrency/in-flight-promise-dedupe'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import ensure from 'node:assert/strict'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import type { AntigravityAccountState } from '../../../shared/agent-accounts/antigravity/antigravity-account-types'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'
import { accountLedger } from './agy-profile-retirement'
import { withCredentialLock } from './antigravity-profile-lock'
import { generationCache, privateEntry } from '../antigravity-private-file'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { AGY_HOST_SELECTION as sel } from '../agy-account-selection'
import { withGrant, metadata, row, type ProfileAccounts } from './antigravity-profile-metadata'
import * as migration from './antigravity-profile-upgrade'
import { hasSecretStore } from '../../../shared/secure-storage/secret-store'
import { resolveCredentialEmail } from '../native-credential-codec'
import { probeAgyIsolationCapability as probeAgy } from './agy-isolation-capability'
import * as iso from './agy-isolation-errors'
import * as auth from './antigravity-profile-login'
import { profileCredential } from './antigravity-profile-credential'
import * as paths from './antigravity-profile-paths'

const { grant, startingState, needsImport, fillProfile, recover } = migration
export class ProfileWriteError extends Error {}
export type { ProfileAccounts } from './antigravity-profile-metadata'
export const selectedRow = (s: ProfileAccounts) => s.byId.get(s.selectedAccountId ?? '')
const cache = generationCache<ProfileAccounts>()
const cold = new InFlightPromiseDedupe<ProfileAccounts>(0)
const limit = 4 * 1024 * 1024
let known: { data: string; ids: Set<string> } | undefined
export const mayBeRejected = (id: string) =>
  known?.data !== getProfileUserDataPath() || known.ids.has(id)
const evidence = generationCache<[string, number, number][]>()
const repairs = new InFlightPromiseDedupe<ProfileAccounts>(0)
export const SIGN_IN_AGAIN = 'Sign in again to use this Antigravity account.'
export async function readManagedLogin(
  state: ProfileAccounts,
  id: string,
  home = homedir(),
  data = getProfileUserDataPath(),
  persist = true
) {
  const saved = state.byId.get(id)
  ensure(saved && !saved.needsReauth, SIGN_IN_AGAIN)
  await (saved.pending && persist && profileAccounts(data).fill(id))
  const dir = await paths.requireAntigravityProfile(data, id, home)
  await paths.assertCommitted(dir)
  const cred = await profileCredential(dir)
  const { identity: idn, authMethod: m, refreshToken: rt } = cred.login
  const email = idn?.email ?? resolveCredentialEmail(cred.login)
  const digest = grant(rt)
  const same = !email || !saved.email || email.toLowerCase() === saved.email.toLowerCase()
  ensure(
    m === saved.authMethod && same && (!idn || !saved.subject || idn.subject === saved.subject),
    'Antigravity profile login changed.'
  )
  if (persist && digest && digest !== saved.grant) {
    await profileAccounts(data).renew(state, id, digest, cred.assertCurrent)
  }
  return cred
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
  type Observation = { id: string; at: number; accepted?: boolean }
  async function ledgerAt(ledger: string, state?: ProfileAccounts, event?: Observation) {
    const previous = known
    const e = await privateEntry(ledger)
    const parse = async () => {
      const rows = JSON.parse(await paths.readPrivate(ledger, e!, limit))
      return z.array(z.tuple([z.string(), z.number(), z.number()])).parse(rows)
    }
    const old = e ? await evidence(ledger, e, parse) : []
    const keep = ([id, time, at]: [string, number, number]) =>
      state?.byId.get(id)?.updatedAt === time && (id !== event?.id || at >= event.at)
    const next = state ? old.filter(keep) : old
    if (state && event && !event.accepted && !next.some(([id]) => id === event.id)) {
      next.push([event.id, state.byId.get(event.id)!.updatedAt, event.at])
    }
    const write = () =>
      writeFileDurable(durableWriteTempPath(ledger), ledger, JSON.stringify(next), 0o600)
    await (!isDeepStrictEqual(old, next) && write())
    if (state || previous === known) {
      known = { data, ids: new Set(next.map(([key]) => key)) }
    }
    return next
  }
  async function publish(state: ProfileAccounts, force = false, sync = false) {
    const [selected, key] = [selectedRow(state), state.selectedAccountId ?? '']
    const dir = selected ? paths.antigravityProfileDir(data, selected.id) : null
    const unavailable = !!(selected?.needsReauth || selected?.pending)
    const wanted = unavailable ? 'sign-in-required' : (dir ?? paths.SYSTEM_DEFAULT)
    const matches = async (repair = false) => {
      const e = await privateEntry(ptr)
      const onErr = (x: unknown) => (repair && x instanceof TypeError ? null : Promise.reject(x))
      return !!e && (await paths.readPrivate(ptr, e).catch(onErr)) === wanted
    }
    if (!force && (await matches(true))) {
      const active = selected && !unavailable
      if (dir && active) {
        await paths.privateDirectory(dir, false)
        await paths.privateDirectory(paths.antigravityProfileAppDataDir(dir), false)
      }
      return void (
        (sync || sel.current() !== key) && sel.note(state),
        active && sel.target() !== key && sel.noteVerifiedLogin(key)
      )
    }
    await writePtr(dir, unavailable)
    ensure(await matches(), 'Incorrect host pointer.')
    sel.note(state)
  }
  async function locked<T>(run: (ledger: string) => Promise<T>, home = homedir()) {
    await paths.profileContext(data, home)
    await paths.privateDirectory(root, true)
    return accountLedger(root, run, true)
  }
  type Change<T> = (s: ProfileAccounts, ledger: string) => Promise<T>
  async function tx(change?: Change<ProfileAccounts>, quiet = false, initial?: ProfileAccounts) {
    return locked(async (ledger) => {
      await paths.profileDirectoryIdentity(root)
      const existing = await load()
      const before = await startingState(data, existing, change ? (initial ?? existing) : null)
      if (!change && before === existing) {
        return before
      }
      const prev = existing && selectedRow(existing)
      const state = change ? await change(before, ledger) : before
      const [changed, selected] = [state !== existing, selectedRow(state)]
      const invalidate = (existing?.selectedAccountId ?? null) !== state.selectedAccountId
      if (changed) {
        try {
          const json = JSON.stringify({ ...state, byId: undefined })
          ensure(Buffer.byteLength(json) <= limit, 'Account metadata is too large.')
          await (existing && invalidate ? writePtr(null, true) : 0)
          await paths.profileDirectoryIdentity(root)
          await writeFileDurable(durableWriteTempPath(file), file, json, 0o600)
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
  const read = async (retry = false) => {
    await paths.profileContext(data)
    const state = await load()
    const warm = state && !hasSecretStore()
    return (warm || !(await needsImport(data, state, retry))) && state ? state : cold.run(file, tx)
  }
  const fill = (id: string) => fillProfile(data, id, load, tx)
  const renew = (seen: ProfileAccounts, id: string, digest: string, check: () => Promise<void>) =>
    tx(async (state) => {
      ensure(state.revision === seen.revision, 'Antigravity accounts changed.')
      await check()
      return withGrant(state, id, digest)
    }, true)
  const account = (state: ProfileAccounts, id: string) => {
    const a = state.byId.get(id)
    const base = a && auth.disconnectedAntigravityAccount(data, a)
    return base && { ...base, needsReauth: a.needsReauth || !!a.pending, updatedAt: a.updatedAt }
  }
  async function login(id?: string): Promise<auth.ProfileLogin> {
    let start = await (id ? read(true) : read(true).catch(recover))
    if (id && start.byId.get(id)?.pending) {
      await fill(id).catch(() => migration.clearInterruptedFill(data, id, tx))
      start = (await load()) ?? start
    }
    const expected = id ? account(start, id) : undefined
    ensure(!id || (expected && !start.byId.get(id)?.retiring), 'Antigravity account was removed.')
    return {
      userDataDir: data,
      account: expected,
      inactive: !!id && id !== start.selectedAccountId,
      read: async (key) => account((await load()) ?? start, key),
      save: async (next, prior) => {
        const { login: g } = await profileCredential(next.profileDir)
        const dir = paths.antigravityProfileDir(data, next.id)
        const ok = next.subject && g.identity?.subject === next.subject && next.profileDir === dir
        ensure(ok, 'Antigravity login changed before saving.')
        const save: Change<ProfileAccounts> = async (state) => {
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
            ...state,
            revision: randomUUID(),
            accounts: [...new Map(state.byId).set(next.id, saved).values()],
            selectedAccountId: old ? state.selectedAccountId : next.id
          })
        }
        await tx(save, false, start)
      }
    }
  }
  type Edit = Partial<Omit<ProfileAccounts, 'revision' | 'byId'>>
  function edit(change: (s: ProfileAccounts) => Edit | undefined) {
    return tx(async (state) => {
      const updates = change(state)
      return updates ? metadata.parse({ ...state, ...updates, revision: randomUUID() }) : state
    }, true)
  }
  async function select(id: string | null, before?: Change<void>, agy?: iso.AgyTarget) {
    let changed = false
    const { halt, checkCap } = await iso.prepareAgySelection(probeAgy, file, id, agy)
    const check = async (s: ProfileAccounts, persist = true) => {
      if (!checkCap) {
        return s
      }
      const { login } = await readManagedLogin(s, id!, homedir(), data, persist)
      checkCap(login.unified)
      return withGrant(s, id!, grant(login.refreshToken))
    }
    const initial = !id && !halt() ? await read(true).catch(recover) : undefined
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
        : tx(
            async (s, ledger) => {
              s = halt() ? s : await check(s, false)
              await (!halt() && before?.(s, ledger))
              changed = !halt() && id !== s.selectedAccountId
              return changed ? { ...s, selectedAccountId: id, revision: randomUUID() } : s
            },
            false,
            initial
          )
    }
    await (id && !halt() && (await read(true)).byId.get(id)?.pending && fill(id))
    const dir = id && !halt() ? await paths.requireAntigravityProfile(data, id, homedir()) : null
    return { state: dir ? await withCredentialLock(dir, run) : await run(), changed }
  }
  const rebuildPointer = () => repairs.run(file, () => read().then(() => tx(async (s) => s)))
  const saveUsage = (update: (s: ProfileAccounts) => ProfileAccounts['accounts'] | undefined) =>
    tx(async (s) => {
      const accounts = update(s)
      return accounts ? metadata.parse({ ...s, accounts }) : s
    }, true)
  const index = { locked, load, publish, root, ptr, saveUsage }
  return { fill, read, renew, login, edit, select, signedOut, ledgerAt, rebuildPointer, ...index }
}
export function profileAccountState(state: ProfileAccounts): AntigravityAccountState {
  const s = selectedRow(state)
  const a = !s || s.needsReauth ? null : s
  return {
    accounts: state.accounts.map(
      ({ grant: _g, retiring: _r, usage: _u, pending: _p, importedName: _n, ...row }) => row
    ),
    selectedAccountId: state.selectedAccountId,
    activeAccountId: a?.id ?? null,
    profileAccounts: true,
    listError: migration.importError(getProfileUserDataPath(), state),
    currentAccount: a && {
      email: a.email,
      subject: a.subject,
      authMethod: a.authMethod,
      identityKnown: !!a.subject
    }
  }
}
