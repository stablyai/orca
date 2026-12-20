import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { agyProfileRoutingEnabled } from '../../../shared/shell/launch/agents/agy-shell-function'
import { applyAntigravityAccountSelection } from '../../runtime/rpc/methods/accounts/antigravity-account-select'
import { STALE_THRESHOLD_MS } from '../../rate-limits/service/service-types'
import * as quota from '../agy-quota-group'
import * as selection from '../native-account-selection-commit'
import { agySignsInWithPersonalGoogle } from '../antigravity-host-acp'
import { profileReading } from '../../rate-limits/providers/antigravity/antigravity-profile-recorder'
import { removeProfile } from './agy-profile-retirement'
import { profileChallenged } from '../../rate-limits/providers/antigravity/antigravity-profile-usage'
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
const unsupported = async (): Promise<never> => {
  throw new Error('Sign in to a private Antigravity profile instead.')
}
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
      const next = { ...row, displayName: displayName ?? undefined }
      const rename = (a: Row) => (a === row ? next : a)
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
export const sourceHome = (id: string) => ({
  variable: 'GEMINI_HOME',
  path: paths.antigravityProfileDir(getProfileUserDataPath(), id)
})
type Row = profiles.ProfileAccounts['accounts'][number]
const unavailable = (row: Row) =>
  (row.signedOutAt ?? -1) >= row.updatedAt ||
  profileChallenged(sourceHome(row.id).path, row.updatedAt)
const personal = (row: Row) =>
  !row.needsReauth && ['consumer', 'oauth-personal', ''].includes(row.authMethod)
export async function profileBackups(paused: ReadonlySet<string>, now: number, ok = () => true) {
  const state = await readState()
  const source = profiles.selectedRow(state)
  const accounts: Parameters<typeof quota.readAgySwitchBackups>[0]['accounts'] = []
  const read = (id: string) => profiles.readManagedLogin(state, id).catch(() => null)
  const verified = source && personal(source) && ok() && (await read(source.id))
  if (!source || !verified) {
    return
  }
  const logins = new Map([[source.id, verified.login]])
  for (const row of state.accounts) {
    if (!ok()) {
      return
    }
    const rateLimits = profileReading(row)
    const target = { runtime: 'host' as const, wslDistro: null }
    const sourceType = 'verified-profile' as const
    const usage = rateLimits ? [{ target, rateLimits, source: sourceType }] : undefined
    accounts.push({ ...row, credentials: row.id, usage })
    const skip = row === source || !personal(row) || paused.has(row.id)
    const sameUser = source.subject && source.subject === row.subject
    const sameGrant = source.grant && source.grant === row.grant
    if (skip || sameUser || sameGrant || unavailable(row)) {
      continue
    }
    const cred = await read(row.id)
    if (cred) {
      logins.set(row.id, cred.login)
    }
  }
  const parse = (id: string) => logins.get(id) ?? assert.fail()
  const vault = { accounts, selectedAccountId: source.id }
  const scan = () => quota.readAgySwitchBackups(vault, parse, paused, now)
  const snapshot = ok() ? scan() : undefined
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
    const { state } = await store().select(accountId, async (current) => {
      if (!guard || current.revision !== revision || current.selectedAccountId !== guard.source) {
        throw new selection.AntigravitySelectionSuperseded()
      }
      const row = saved(current, accountId)
      const blocked = () =>
        quota.agyReadingVetoesGroup(profileReading(row), group, now(), STALE_THRESHOLD_MS) ||
        unavailable(row)
      const commit = !blocked() && (await guard.prepare())
      if (!commit || blocked()) {
        throw new selection.AntigravitySelectionSuperseded()
      }
      commit()
    })
    const opts = { outgoingAccountId: guard?.source, skipFetch: true }
    const usage = runtime.getUsageRateLimits?.()
    void usage?.refreshForAntigravityAccountChange(target, opts).catch(() => {})
    return viewState(state)
  }
}
export async function profileSignedOut(id: string, at: number) {
  const state = await store().rejectLogin(id, at)
  const row = profiles.selectedRow(state)
  return row?.id === id && !row.needsReauth && row.updatedAt <= at && (row.signedOutAt ?? -1) >= at
}
