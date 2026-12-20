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
function saved(state: profiles.ProfileAccounts, id: string) {
  const row = state.byId.get(id)
  assert(row, 'Antigravity account was not found.')
  return row
}
const unsupported = async (): Promise<never> => {
  throw new Error('Sign in to a private Antigravity profile instead.')
}
class ProfileService extends host.AntigravityAccountService {
  constructor(
    readonly home: string,
    private readonly system: host.AntigravityCredentialBackend
  ) {
    super(
      { read: unsupported, write: unsupported },
      { ...system, write: unsupported, automaticSelection: async () => true }
    )
  }
  override async listAccounts() {
    return profiles.profileAccountState(await profiles.profileAccounts().read())
  }
  override readonly readCurrentAccount = async () => {
    const state = await profiles.profileAccounts().read()
    const credential = !state.selectedAccountId && (await this.system.read())
    const latest = state.selectedAccountId ? state : await profiles.profileAccounts().read()
    if (!credential || latest.revision !== state.revision) {
      return profiles.profileAccountState(latest)
    }
    const empty = { accounts: [], selectedAccountId: null }
    const resolve = native.resolveAntigravityLogin
    const view = native.antigravityLoginView(empty, credential, resolve, false)
    return {
      ...profiles.profileAccountState(state),
      currentAccount: native.antigravityAccountState(empty, view, false, Date.now()).currentAccount
    }
  }
  override readonly readSelection = async () => {
    const { selectedAccountId, byId } = await profiles.profileAccounts().read()
    return { selectedAccountId, accountIds: [...byId.keys()] }
  }
  override readonly addCurrentAccount = unsupported
  override readonly syncDriftingAccounts = async () => {}
  override async prepareForLaunch() {
    return (await this.readSelection()).selectedAccountId ?? ''
  }
  override async selectAccount(id: string) {
    return profiles.profileAccountState((await profiles.profileAccounts().select(id)).state)
  }
  override async removeAccount(id: string) {
    return profiles.profileAccountState(await removeProfile(id))
  }
  override readonly renameAccount = async (accountId: string, name: string | null) => {
    const displayName = normalizeManagedAccountDisplayName(name)
    await profiles.profileAccounts().edit((state) => {
      const row = saved(state, accountId)
      if ((row.displayName ?? null) !== displayName) {
        const next = { ...row, displayName: displayName ?? undefined }
        return { accounts: state.accounts.map((a) => (a === row ? next : a)) }
      }
      return undefined
    })
    return { accountId, displayName }
  }
  override readonly reorderAccounts = async (ids: readonly string[]) => {
    await profiles.profileAccounts().edit((state) => {
      assert(isCompleteProviderAccountOrder(state.accounts, ids), 'Saved accounts changed.')
      if (state.accounts.some((a, i) => a.id !== ids[i])) {
        return { accounts: ids.map((id) => saved(state, id)) }
      }
      return undefined
    })
  }
}
let service: ProfileService | undefined
export function profileService(backend: (home: string) => host.AntigravityCredentialBackend) {
  const home = homedir()
  if (service?.home !== home) {
    service = new ProfileService(home, backend(home))
  }
  return service
}
export const profileIds = async () => (await profiles.profileAccounts().read()).byId
export const sourceHome = (id: string) => ({
  variable: 'GEMINI_HOME',
  path: paths.antigravityProfileDir(getProfileUserDataPath(), id)
})
const personal = (row: profiles.ProfileAccounts['accounts'][number]) =>
  !row.needsReauth && ['consumer', 'oauth-personal', ''].includes(row.authMethod)
export async function profileBackups(
  paused: ReadonlySet<string>,
  now: number,
  shouldContinue = () => true
) {
  const state = await profiles.profileAccounts().read()
  const source = profiles.selectedRow(state)
  if (!source || !personal(source) || !shouldContinue()) {
    return
  }
  const accounts: Parameters<typeof quota.readAgySwitchBackups>[0]['accounts'] = []
  const read = (id: string) => profiles.readManagedLogin(state, id).catch(() => null)
  const verified = await read(source.id)
  if (!verified) {
    return
  }
  const logins = new Map([[source.id, verified.login]])
  for (const row of state.accounts) {
    if (!shouldContinue()) {
      return
    }
    const rateLimits = profileReading(row)
    const target = { runtime: 'host' as const, wslDistro: null }
    accounts.push({
      ...row,
      credentials: row.id,
      usage: rateLimits ? [{ target, rateLimits, source: 'verified-profile' }] : undefined
    })
    if (
      row === source ||
      !personal(row) ||
      paused.has(row.id) ||
      (source.subject && source.subject === row.subject) ||
      (source.grant && source.grant === row.grant) ||
      (row.signedOutAt ?? -1) >= row.updatedAt ||
      profileChallenged(sourceHome(row.id).path, row.updatedAt)
    ) {
      continue
    }
    const cred = await read(row.id)
    if (cred) {
      logins.set(row.id, cred.login)
    }
  }
  if (!shouldContinue()) {
    return
  }
  const parse = (id: string) => {
    const login = logins.get(id)
    assert(login)
    return login
  }
  const vault = { accounts, selectedAccountId: source.id }
  const snapshot = quota.readAgySwitchBackups(vault, parse, paused, now)
  const home = sourceHome(source.id)
  return snapshot && { ...snapshot, profileRevision: state.revision, home }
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
    const { state } = await profiles.profileAccounts().select(accountId, async (current) => {
      if (!guard || current.revision !== revision || current.selectedAccountId !== guard.source) {
        throw new selection.AntigravitySelectionSuperseded()
      }
      const row = saved(current, accountId)
      const blocked = () =>
        quota.agyReadingVetoesGroup(profileReading(row), group, now(), STALE_THRESHOLD_MS) ||
        (row.signedOutAt ?? -1) >= row.updatedAt ||
        profileChallenged(sourceHome(accountId).path, row.updatedAt)
      const commit = !blocked() && (await guard.prepare())
      if (!commit || blocked()) {
        throw new selection.AntigravitySelectionSuperseded()
      }
      commit()
    })
    const opts = { outgoingAccountId: guard?.source, skipFetch: true }
    const usage = runtime.getUsageRateLimits?.()
    void usage?.refreshForAntigravityAccountChange(target, opts).catch(() => {})
    return profiles.profileAccountState(state)
  }
}
export async function profileSignedOut(id: string, at: number) {
  const state = await profiles.profileAccounts().rejectLogin(id, at)
  return state.selectedAccountId === id && profiles.selectedRow(state)?.signedOutAt === at
}
