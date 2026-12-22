import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { agyProfileRoutingEnabled } from '../../../shared/shell/launch/agents/agy-shell-function'
import { applyAntigravityAccountSelection } from '../../runtime/rpc/methods/accounts/antigravity-account-select'
import {
  hostAgyProbeTarget,
  resolveHostAgyLaunch
} from '../../runtime/rpc/methods/accounts/agy-host-launch'
import { antigravityLaunchSettingsSignature } from '../antigravity-host-acp-version'
import { STALE_THRESHOLD_MS } from '../../rate-limits/service/service-types'
import * as quota from '../agy-quota-group'
import * as selection from '../native-account-selection-commit'
import { agySignsInWithPersonalGoogle } from '../antigravity-host-acp'
import { profileReading } from '../../rate-limits/providers/antigravity/antigravity-profile-recorder'
import { discard, pendingLogins } from './antigravity-profile-upgrade'
import { scrub, retries } from './agy-profile-retirement'
import { withProfileLock } from './antigravity-profile-lock'
import { privateEntry } from '../antigravity-private-file'
import { readdir } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { AGY_HOST_SELECTION as tracked } from '../agy-account-selection'
import { ANTIGRAVITY_LAUNCH_GATE } from '../antigravity-chat-account'
import * as usage from '../../rate-limits/providers/antigravity/antigravity-profile-usage'
import { normalizeManagedAccountDisplayName } from '../../../shared/agent-accounts/managed-account-display-names'
import { isCompleteProviderAccountOrder } from '../../../shared/agent-accounts/provider-account-order'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import * as native from '../native-account-state'
import * as host from '../native-account-service'
import * as profiles from './antigravity-profile-accounts'
import * as paths from './antigravity-profile-paths'
const { profileAccounts: store, profileAccountState: viewState } = profiles
const readState = () => store().read()
const saved = (state: profiles.ProfileAccounts, id: string) =>
  state.byId.get(id) ?? assert.fail('Antigravity account was not found.')
const unsupported = async () => assert.fail('Sign in to a private Antigravity profile instead.')
class ProfileService extends host.AntigravityAccountService {
  constructor(
    readonly home: string,
    private readonly system: host.AntigravityCredentialBackend
  ) {
    const disabled = { read: unsupported, write: unsupported }
    super(disabled, { ...system, write: unsupported, automaticSelection: async () => true })
  }
  override listAccounts = async () => viewState(await readState())
  override readonly readCurrentAccount = async () => {
    const state = await readState()
    const credential = !state.selectedAccountId && (await this.system.read())
    const latest = state.selectedAccountId ? state : await readState()
    if (!credential || latest.revision !== state.revision) {
      return viewState(latest)
    }
    const empty = { accounts: [], selectedAccountId: null }
    const resolve = native.resolveAntigravityLogin
    const view = native.antigravityLoginView(empty, credential, resolve, false)
    const { currentAccount } = native.antigravityAccountState(empty, view, false, Date.now())
    return { ...viewState(state), currentAccount }
  }
  override readonly readSelection = async () => {
    const { selectedAccountId, byId } = await readState()
    return { selectedAccountId, accountIds: [...byId.keys()] }
  }
  override readonly addCurrentAccount = unsupported
  override readonly syncDriftingAccounts = async () => {}
  override prepareForLaunch = async () => (await readState()).selectedAccountId ?? ''
  override selectAccount = async (id: string) => viewState((await store().select(id)).state)
  override removeAccount = async (id: string) => viewState(await removeProfile(id))
  override readonly renameAccount = async (accountId: string, name: string | null) => {
    const displayName = normalizeManagedAccountDisplayName(name)
    await store().edit((state) => {
      const row = saved(state, accountId)
      const rename = (a: Row) => (a === row ? { ...a, displayName: displayName ?? undefined } : a)
      const same = (row.displayName ?? null) === displayName
      return same ? undefined : { accounts: state.accounts.map(rename) }
    })
    return { accountId, displayName }
  }
  override readonly reorderAccounts = async (ids: readonly string[]) => {
    await store().edit((state) => {
      assert(isCompleteProviderAccountOrder(state.accounts, ids), 'Saved accounts changed.')
      const changed = state.accounts.some((a, i) => a.id !== ids[i])
      return changed ? { accounts: ids.map((id) => saved(state, id)) } : undefined
    })
  }
}
let service: ProfileService | undefined
export function profileService(backend: (home: string) => host.AntigravityCredentialBackend) {
  const home = homedir()
  return service?.home === home ? service : (service = new ProfileService(home, backend(home)))
}
export const profileIds = async () => (await readState()).byId
const profilePath = (id: string) => paths.antigravityProfileDir(getProfileUserDataPath(), id)
export const sourceHome = (id: string) => ({ variable: 'GEMINI_HOME', path: profilePath(id) })
type Row = profiles.ProfileAccounts['accounts'][number]
async function rejected(ledger?: string) {
  const rows = ledger ? await store().ledgerAt(ledger) : await store().signedOut()
  const times = new Map(rows.map(([id, time]) => [id, time]))
  return (row: Row) =>
    times.get(row.id) === row.updatedAt ||
    usage.profileChallenged(profilePath(row.id), row.updatedAt)
}
const personal = (row: Row) =>
  !row.needsReauth && ['consumer', 'oauth-personal', ''].includes(row.authMethod)
export async function profileBackups(paused: ReadonlySet<string>, now: number, ok = () => true) {
  const state = await store().load()
  if (!state) {
    return
  }
  const [source, unavailable] = [profiles.selectedRow(state), await rejected()]
  const accounts: Parameters<typeof quota.readAgySwitchBackups>[0]['accounts'] = []
  const pending = pendingLogins(getProfileUserDataPath(), state)
  const read = async (row: Row) =>
    row.pending
      ? pending(row.id)
      : (
          await profiles
            .readManagedLogin(state, row.id, homedir(), getProfileUserDataPath(), false)
            .catch(() => null)
        )?.login
  const verified = source && personal(source) && ok() && (await read(source))
  if (!source || !verified) {
    return
  }
  const logins = new Map([[source.id, verified]])
  const [target, sourceType] = [{ runtime: 'host', wslDistro: null }, 'verified-profile'] as const
  for (const row of state.accounts) {
    if (!ok()) {
      return
    }
    const rateLimits = profileReading(row)
    const usage = rateLimits ? [{ target, rateLimits, source: sourceType }] : undefined
    accounts.push({ ...row, credentials: row.id, usage })
    const skip = row === source || !personal(row) || paused.has(row.id)
    const sameUser = source.subject && source.subject === row.subject
    const sameGrant = source.grant && source.grant === row.grant
    const cred = !(skip || sameUser || sameGrant || unavailable(row)) && (await read(row))
    void (cred && logins.set(row.id, cred))
  }
  const parse = (id: string) => logins.get(id) ?? assert.fail()
  const vault = { accounts, selectedAccountId: source.id }
  const snapshot = ok() ? quota.readAgySwitchBackups(vault, parse, paused, now) : undefined
  return snapshot && { ...snapshot, profileRevision: state.revision, home: sourceHome(source.id) }
}
export const unpublished = (error: unknown) =>
  error instanceof profiles.ProfileWriteError || selection.isDefinitePrePublishFailure(error)
export const personalSwitchHome = (home: string) =>
  agyProfileRoutingEnabled() ? Promise.resolve(true) : agySignsInWithPersonalGoogle(home)
type Select = typeof applyAntigravityAccountSelection
type Group = quota.AgyQuotaGroup
export function selectAfterLimit(group: Group, now: () => number, revision?: string): Select {
  if (!agyProfileRoutingEnabled()) {
    return applyAntigravityAccountSelection
  }
  return async (runtime, _service, { target, accountId }, guard) => {
    let resolvedSig: string | null = null
    const { state, changed } = await store().select(
      accountId,
      async (current, ledger) => {
        const stale = new selection.AntigravitySelectionSuperseded()
        const sameLaunch = () => {
          const settings = runtime.requireStore?.()?.getSettings()
          return (
            resolvedSig !== null &&
            Boolean(settings && antigravityLaunchSettingsSignature(settings) === resolvedSig)
          )
        }
        assert(sameLaunch(), stale)
        const { revision: rev, selectedAccountId: id } = current
        assert(guard && rev === revision && id === guard.source, stale)
        const [row, unavailable] = [saved(current, accountId), await rejected(ledger)]
        const blocked = () =>
          quota.agyReadingVetoesGroup(profileReading(row), group, now(), STALE_THRESHOLD_MS) ||
          unavailable(row)
        const commit = !blocked() && (await guard.prepare())
        assert(commit && !blocked() && sameLaunch(), stale)
        commit()
      },
      async () => {
        const resolved = await resolveHostAgyLaunch(runtime, { cachedOnly: true })
        resolvedSig = resolved?.launchSignature ?? null
        return hostAgyProbeTarget(resolved?.input)
      }
    )
    assert(changed, new selection.AntigravitySelectionSuperseded())
    const opts = { outgoingAccountId: guard?.source, skipFetch: true }
    const usage = runtime.getUsageRateLimits?.()
    void usage?.refreshForAntigravityAccountChange(target, opts).catch(() => {})
    return viewState(state)
  }
}
export async function profileSignedOut(id: string, at: number) {
  const { locked, load, ledgerAt } = store()
  return locked(async (file) => {
    const state = await load()
    const row = state && profiles.selectedRow(state)
    const valid = row?.id === id && !row.needsReauth && row.updatedAt <= at && Number.isFinite(at)
    return valid && !!(await ledgerAt(file, state!, id, at))
  })
}
const idle = (id: string) => assert(!tracked.hasTrackedProcess(id), 'Close running sessions.')
const fenced = new Map<string, string>()
const identity = paths.profileDirectoryIdentity
async function retire(state: profiles.ProfileAccounts, rows: Row[], explicit = false) {
  const [data, done] = [getProfileUserDataPath(), new Set<string>()]
  const selected = state.selectedAccountId
  const currentRevision = (s: profiles.ProfileAccounts) => assert.equal(s.revision, state.revision)
  for (const { id, retiring, needsReauth } of rows) {
    const dir = paths.antigravityProfileDir(data, id)
    const clean = async () => {
      idle(id)
      currentRevision(await readState())
      if ((needsReauth || state.byId.get(id)?.pending) && !(await privateEntry(dir))) {
        await discard(dir)
        return
      }
      await (retiring ? undefined : paths.requireAntigravityProfile(data, id, homedir()))
      const key = retiring ?? (await identity(dir))
      await scrub(data, id, key, async () => {
        assert.equal(await identity(dir), key)
        await paths.assertCommitted(dir)
        if (!retiring) {
          const marked = { ...state.byId.get(id)!, needsReauth: true, retiring: key }
          state = await store().edit((current) => {
            currentRevision(current)
            idle(id)
            const accounts = current.accounts.map((a) => (a.id === id ? marked : a))
            return { accounts, selectedAccountId: selected === id ? null : selected }
          })
        }
        fenced.set(id, key)
        idle(id)
      })
    }
    try {
      idle(id)
      void (retiring && fenced.set(id, retiring))
      await paths.withAntigravityProfileLock(dir, () => withProfileLock(dirname(dir), dir, clean))
      usage.forgetChallenge(dir)
      done.add(id)
    } catch (error) {
      assert(!explicit, error instanceof Error ? error : String(error))
    }
  }
  const finish = (current: profiles.ProfileAccounts) => {
    currentRevision(current)
    for (const id of done) {
      idle(id)
      assert.equal(current.byId.get(id)?.pending, state.byId.get(id)?.pending)
    }
    const accounts = current.accounts.filter((a) => !done.has(a.id))
    const removedIds = [...new Set([...(current.removedIds ?? []), ...done])]
    return {
      accounts,
      removedIds,
      vaultVersion: undefined,
      selectedAccountId: selected && done.has(selected) ? null : selected
    }
  }
  const result = done.size ? await store().edit(finish) : state
  done.forEach((id) => fenced.delete(id))
  return done.size ? store().read(true) : result
}
const run = (state: profiles.ProfileAccounts, rows: Row[], manual = false) => {
  const work = () => retire(state, rows, manual)
  const safe = rows.every((r) => r.retiring && fenced.get(r.id) === r.retiring)
  return safe ? work() : ANTIGRAVITY_LAUNCH_GATE.run(async () => {}, work, { stopRetained: false })
}
export async function removeProfile(id: string) {
  const state = await readState()
  return run(state, [saved(state, id)], true)
}
let scanned: string | undefined
let legacy = new Set<string>()
const pending = new WeakMap<profiles.ProfileAccounts, Row[]>()
export async function recoverRetirements() {
  const { root, rebuildPointer } = store()
  const state = await rebuildPointer()
  const active = profiles.selectedRow(state)
  void (
    active?.pending &&
    store()
      .fill(active.id)
      .catch(() => {})
  )
  const rows = pending.get(state) ?? state.accounts.filter((a) => a.retiring)
  pending.set(state, rows)
  if (scanned !== root) {
    legacy = new Set((await readdir(root)).filter((n) => /^\.removed-[\da-f-]{36}$/i.test(n)))
    scanned = root
  }
  for (const name of legacy) {
    const path = join(root, name)
    const clean = async () =>
      (await privateEntry(path)) && scrub(dirname(root), name, await identity(path))
    await clean().then(() => legacy.delete(name), Boolean)
  }
  retries.forEach((_, id) => !state.byId.get(id)?.retiring && !legacy.has(id) && retries.delete(id))
  fenced.forEach((v, id) => state.byId.get(id)?.retiring !== v && fenced.delete(id))
  const eligible = rows.filter((r) => !tracked.hasTrackedProcess(r.id))
  await (eligible.length && run(state, eligible))
}
