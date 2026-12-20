import { InFlightPromiseDedupe } from '../../../shared/concurrency/in-flight-promise-dedupe'
import { createHash, randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { AntigravityAccountState } from '../../../shared/agent-accounts/antigravity/antigravity-account-types'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'
import { withProfileLock, withCredentialLock } from './antigravity-profile-lock'
import { privateEntry } from '../antigravity-private-file'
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

import { profileIndex, row, metadata, selectedRow, limit } from './agy-profile-launch'
type ProfileAccounts = ReturnType<typeof metadata.parse>
export { type ProfileAccounts, selectedRow } from './agy-profile-launch'
export class ProfileWriteError extends Error {}
const URL = 'https://openidconnect.googleapis.com/v1/userinfo'
const METHODS = ['', 'consumer', 'business', 'oauth-personal', 'oauth-business']
const grant = (r: string | null) => (r ? createHash('sha256').update(r).digest('hex') : undefined)
function ensure(ok: unknown, message: string): asserts ok {
  if (!ok) {
    throw new Error(message)
  }
}
const repairs = new InFlightPromiseDedupe<ProfileAccounts>(0)
const cold = new InFlightPromiseDedupe<ProfileAccounts>(0)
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
  const { root, ptr, file, lock, load, writePtr, publish } = profileIndex(data)
  async function upgrade() {
    const dir = join(data, 'antigravity-accounts')
    const decode = process.platform === 'win32' ? parseAntigravityWindowsSnapshot : undefined
    try {
      const pointer = await paths.readAntigravityHostPointer(data)
      ensure(pointer.kind === 'system-default', 'Missing index.')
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
  type Change = (s: ProfileAccounts) => Promise<ProfileAccounts>
  async function tx(change?: Change, metadataOnly = false) {
    await paths.profileContext(data)
    await paths.privateDirectory(root, true)
    await paths.profileDirectoryIdentity(root)
    await paths.privateDirectory(join(root, '.locks'), true)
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
        try {
          const json = JSON.stringify({ ...state, byId: undefined })
          ensure(Buffer.byteLength(json) <= limit, 'Account metadata is too large.')
          await (invalidate ? writePtr(null, true) : 0)
          await paths.profileDirectoryIdentity(root)
          const prevGen = metadataOnly && paths.stamp((await privateEntry(root))!)
          await writeFileDurable(durableWriteTempPath(file), file, json, 0o600)
          const next = prevGen && (await privateEntry(root).catch(() => undefined))
          void (next && paths.advanceProfileNamesGeneration(root, prevGen, next))
        } catch (error) {
          const restore = invalidate && existing
          await (restore ? publish(restore).catch(() => sel.note(restore)) : undefined)
          throw new ProfileWriteError(String(error), { cause: error })
        }
      }
      const force = !existing || invalidate || selected?.needsReauth !== prev?.needsReauth
      if (metadataOnly && !force) {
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
            signedOutAt: undefined,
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
  const rejectLogin = (id: string, at: number) =>
    tx(async (state) => {
      const a = selectedRow(state)
      if (a?.id !== id || a.needsReauth || a.updatedAt > at || (a.signedOutAt ?? -1) >= at) {
        return state
      }
      const accounts = state.accounts.map((r) => (r === a ? { ...a, signedOutAt: at } : r))
      return metadata.parse({ ...state, accounts })
    }, true)
  const rebuildPointer = () => repairs.run(file, () => tx(async (state) => state))
  return { read, login, edit, select, rejectLogin, rebuildPointer }
}
export function profileAccountState(state: ProfileAccounts): AntigravityAccountState {
  const s = selectedRow(state)
  const a = !s || s.needsReauth ? null : s
  return {
    accounts: state.accounts.map(({ grant: _g, retiring: _r, signedOutAt: _at, ...row }) => row),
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
