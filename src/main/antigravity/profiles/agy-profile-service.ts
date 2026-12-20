import { homedir } from 'node:os'
import { agyProfileRoutingEnabled } from '../../../shared/shell/launch/agents/agy-shell-function'
import { applyAntigravityAccountSelection } from '../../runtime/rpc/methods/accounts/antigravity-account-select'
import { readAgySwitchBackups } from '../agy-quota-group'
import {
  isDefinitePrePublishFailure,
  AntigravitySelectionSuperseded
} from '../native-account-selection-commit'
import { agySignsInWithPersonalGoogle } from '../antigravity-host-acp'
import { profileReading } from '../../rate-limits/providers/antigravity/antigravity-profile-recorder'
import { removeProfile } from './agy-profile-retirement'
import { profileChallenged } from '../../rate-limits/providers/antigravity/antigravity-profile-usage'
import { normalizeManagedAccountDisplayName } from '../../../shared/agent-accounts/managed-account-display-names'
import { isCompleteProviderAccountOrder } from '../../../shared/agent-accounts/provider-account-order'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import {
  antigravityAccountState,
  antigravityLoginView,
  resolveAntigravityLogin
} from '../native-account-state'
import {
  AntigravityAccountService,
  type AntigravityCredentialBackend
} from '../native-account-service'
import * as profiles from './antigravity-profile-accounts'
import * as paths from './antigravity-profile-paths'

function saved(state: profiles.ProfileAccounts, id: string) {
  const row = state.byId.get(id)
  if (!row) {
    throw new Error('Antigravity account was not found.')
  }
  return row
}

const unsupported = async (): Promise<never> => {
  throw new Error('Sign in to a private Antigravity profile instead.')
}

class ProfileService extends AntigravityAccountService {
  constructor(
    readonly home: string,
    private readonly system: AntigravityCredentialBackend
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
    const saved = profiles.profileAccountState(state)
    if (state.selectedAccountId) {
      return saved
    }
    const credential = await this.system.read()
    const latest = await profiles.profileAccounts().read()
    if (latest.revision !== state.revision) {
      return profiles.profileAccountState(latest)
    }
    const empty = { accounts: [], selectedAccountId: null }
    const view =
      credential && antigravityLoginView(empty, credential, resolveAntigravityLogin, false)
    return {
      ...saved,
      currentAccount: antigravityAccountState(empty, view, false, Date.now()).currentAccount
    }
  }
  override readonly readSelection = async () => {
    const { selectedAccountId, accounts } = await profiles.profileAccounts().read()
    return { selectedAccountId, accountIds: accounts.map((a) => a.id) }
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
      if ((row.displayName ?? null) === displayName) {
        return
      }
      return {
        accounts: state.accounts.map((a) =>
          a === row ? { ...row, displayName: displayName ?? undefined } : a
        )
      }
    })
    return { accountId, displayName }
  }
  override readonly reorderAccounts = async (ids: readonly string[]) => {
    await profiles.profileAccounts().edit((state) => {
      if (!isCompleteProviderAccountOrder(state.accounts, ids)) {
        throw new Error('Saved Antigravity accounts changed. Refresh before reordering again.')
      }
      if (state.accounts.some((a, i) => a.id !== ids[i])) {
        return { accounts: ids.map((id) => saved(state, id)) }
      }
      return undefined
    })
  }
}
let service: ProfileService | undefined
export function profileService(backend: (home: string) => AntigravityCredentialBackend) {
  const home = homedir()
  if (service?.home !== home) {
    service = new ProfileService(home, backend(home))
  }
  return service
}

const sourceHome = (id: string) => ({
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
  if (!source || !personal(source)) {
    return
  }
  const accounts: Parameters<typeof readAgySwitchBackups>[0]['accounts'] = []
  const logins = new Map<string, Awaited<ReturnType<typeof profiles.readManagedLogin>>['login']>()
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
      row !== source &&
      (!personal(row) ||
        paused.has(row.id) ||
        (source.subject && source.subject === row.subject) ||
        (source.grant && source.grant === row.grant) ||
        (row.signedOutAt ?? -1) >= row.updatedAt ||
        profileChallenged(sourceHome(row.id).path, row.updatedAt))
    ) {
      continue
    }
    const cred = await profiles.readManagedLogin(state, row.id).catch(() => null)
    if (cred) {
      logins.set(row.id, cred.login)
    }
  }
  if (!shouldContinue()) {
    return
  }
  const snapshot = readAgySwitchBackups(
    { accounts, selectedAccountId: source.id },
    (id) => {
      const login = logins.get(id)
      if (!login) {
        throw new Error('Antigravity login unavailable.')
      }
      return login
    },
    paused,
    now
  )
  const home = sourceHome(source.id)
  return snapshot && { ...snapshot, profileRevision: state.revision, home, sourceHome }
}

export const unpublished = (error: unknown) =>
  error instanceof profiles.ProfileWriteError || isDefinitePrePublishFailure(error)
export const personalSwitchHome = (home: string) =>
  agyProfileRoutingEnabled() ? Promise.resolve(true) : agySignsInWithPersonalGoogle(home)

type Select = typeof applyAntigravityAccountSelection
export function selectAfterLimit(revision?: string): Select {
  if (!agyProfileRoutingEnabled()) {
    return applyAntigravityAccountSelection
  }
  return async (runtime, _service, { target, accountId }, guard) => {
    const { state } = await profiles.profileAccounts().select(accountId, async (current) => {
      if (!guard || current.revision !== revision || current.selectedAccountId !== guard.source) {
        throw new AntigravitySelectionSuperseded()
      }
      const row = saved(current, accountId)
      if (
        (row.signedOutAt ?? -1) >= row.updatedAt ||
        profileChallenged(sourceHome(accountId).path, row.updatedAt)
      ) {
        throw new AntigravitySelectionSuperseded()
      }
      const commit = await guard.prepare()
      if (!commit) {
        throw new AntigravitySelectionSuperseded()
      }
      commit()
    })
    void runtime
      .getUsageRateLimits?.()
      ?.refreshForAntigravityAccountChange(target, {
        outgoingAccountId: guard?.source,
        skipFetch: true
      })
      .catch(() => {})
    return profiles.profileAccountState(state)
  }
}

export async function profileSignedOut(id: string, at: number) {
  const state = await profiles.profileAccounts().rejectLogin(id, at)
  return state.selectedAccountId === id && profiles.selectedRow(state)?.signedOutAt === at
}
