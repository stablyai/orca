import { agyProfileRoutingEnabled } from '../../../shared/shell/launch/agents/agy-shell-function'
import { applyAntigravityAccountSelection } from '../../runtime/rpc/methods/accounts/antigravity-account-select'
import { readAgySwitchBackups } from '../agy-quota-group'
import { AntigravitySelectionSuperseded } from '../native-account-selection-commit'
import { agySignsInWithPersonalGoogle } from '../antigravity-host-acp'
import { profileReading } from '../../rate-limits/providers/antigravity/antigravity-profile-recorder'

import { randomUUID } from 'node:crypto'
import { rename, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { normalizeManagedAccountDisplayName } from '../../../shared/agent-accounts/managed-account-display-names'
import { isCompleteProviderAccountOrder } from '../../../shared/agent-accounts/provider-account-order'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { AGY_HOST_SELECTION } from '../agy-account-selection'
import { privateEntry } from '../antigravity-private-file'
import {
  antigravityAccountState,
  antigravityLoginView,
  resolveAntigravityLogin
} from '../native-account-state'
import {
  AntigravityAccountService,
  type AntigravityCredentialBackend
} from '../native-account-service'
import { withCredentialLock, withProfileLock } from './antigravity-profile-lock'
import {
  selectedRow,
  readManagedLogin,
  profileAccounts,
  profileAccountState,
  type ProfileAccounts
} from './antigravity-profile-accounts'
import * as paths from './antigravity-profile-paths'

function saved(state: ProfileAccounts, id: string) {
  const row = state.byId.get(id)
  if (!row) {
    throw new Error('Antigravity account was not found.')
  }
  return row
}

async function removeProfile(id: string) {
  const data = getProfileUserDataPath()
  const store = profileAccounts(data)
  const initial = await store.read()
  const row = saved(initial, id)
  const dir = paths.antigravityProfileDir(data, id)
  const root = paths.antigravityProfilesRoot(data)
  const idle = () => {
    if (AGY_HOST_SELECTION.hasTrackedProcess(id)) {
      throw new Error('Close running Antigravity sessions before removing this account.')
    }
  }
  const remove = () =>
    store.edit((state) => {
      idle()
      if (state.revision !== initial.revision) {
        throw new Error('Antigravity accounts changed.')
      }
      return {
        accounts: state.accounts.filter((a) => a.id !== id),
        selectedAccountId: state.selectedAccountId === id ? null : state.selectedAccountId
      }
    })
  return paths.withAntigravityProfileLock(dir, () =>
    withProfileLock(root, dir, async () => {
      if (row.needsReauth && !(await privateEntry(dir))) {
        return remove()
      }
      await paths.requireAntigravityProfile(data, id, homedir())
      const identity = await paths.profileDirectoryIdentity(dir)
      const check = async (path: string) => {
        if ((await paths.profileDirectoryIdentity(path)) !== identity) {
          throw new Error('Antigravity profile changed.')
        }
        idle()
      }
      const state = await withCredentialLock(dir, async () => {
        await paths.assertCommitted(dir)
        await check(dir)
        return remove()
      })
      await check(dir)
      const retired = join(root, `.removed-${randomUUID()}`)
      await rename(dir, retired)
      await check(retired)
      await rm(retired, { recursive: true, force: true, maxRetries: 3 })
      return state
    })
  )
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
    return profileAccountState(await profileAccounts().read())
  }
  override readonly readCurrentAccount = async () => {
    const state = await profileAccounts().read()
    const saved = profileAccountState(state)
    if (state.selectedAccountId) {
      return saved
    }
    const credential = await this.system.read()
    const latest = await profileAccounts().read()
    if (latest.revision !== state.revision) {
      return profileAccountState(latest)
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
    const { selectedAccountId, accounts } = await profileAccounts().read()
    return { selectedAccountId, accountIds: accounts.map((a) => a.id) }
  }
  override readonly addCurrentAccount = unsupported
  override readonly syncDriftingAccounts = async () => {}
  override async prepareForLaunch() {
    return (await this.readSelection()).selectedAccountId ?? ''
  }
  override async selectAccount(id: string) {
    return profileAccountState((await profileAccounts().select(id)).state)
  }
  override async removeAccount(id: string) {
    return profileAccountState(await removeProfile(id))
  }
  override readonly renameAccount = async (accountId: string, name: string | null) => {
    const displayName = normalizeManagedAccountDisplayName(name)
    await profileAccounts().edit((state) => {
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
    await profileAccounts().edit((state) => {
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

const signedOut = new Map<string, number>()
export async function profileBackups(paused: ReadonlySet<string>, now: number) {
  const state = await profileAccounts().read()
  const source = selectedRow(state)
  if (
    !source ||
    source.needsReauth ||
    !['consumer', 'oauth-personal', ''].includes(source.authMethod)
  ) {
    return
  }
  const accounts: Parameters<typeof readAgySwitchBackups>[0]['accounts'] = []
  const logins = new Map<string, Awaited<ReturnType<typeof readManagedLogin>>['login']>()
  for (const row of state.accounts) {
    if (row.needsReauth || !['consumer', 'oauth-personal', ''].includes(row.authMethod)) {
      continue
    }
    const cred = await readManagedLogin(state, row.id).catch(() => null)
    if (!cred) {
      continue
    }
    logins.set(row.id, cred.login)
    const rateLimits = profileReading(state, row)
    const target = { runtime: 'host' as const, wslDistro: null }
    accounts.push({
      ...row,
      signedOutAt: signedOut.get(row.id),
      credentials: row.id,
      usage: rateLimits ? [{ target, rateLimits }] : undefined
    })
  }
  const snapshot = readAgySwitchBackups(
    { accounts, selectedAccountId: source.id },
    (id) => logins.get(id)!,
    paused,
    now
  )
  if (!snapshot) {
    return
  }
  return {
    ...snapshot,
    profileRevision: state.revision,
    home: {
      variable: 'GEMINI_HOME',
      path: paths.antigravityProfileDir(getProfileUserDataPath(), source.id)
    }
  }
}

export const personalSwitchHome = (home: string) =>
  agyProfileRoutingEnabled() ? Promise.resolve(true) : agySignsInWithPersonalGoogle(home)

type Select = typeof applyAntigravityAccountSelection
export function selectAfterLimit(revision?: string): Select {
  if (!agyProfileRoutingEnabled()) {
    return applyAntigravityAccountSelection
  }
  return async (runtime, _service, { target, accountId }, guard) => {
    const { state } = await profileAccounts().select(accountId, async (current) => {
      if (!guard || current.revision !== revision || current.selectedAccountId !== guard.source) {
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
    return profileAccountState(state)
  }
}

export async function profileSignedOut(id: string, at: number) {
  const state = await profileAccounts().read()
  if (state.selectedAccountId !== id || (state.byId.get(id)?.updatedAt ?? Infinity) > at) {
    return false
  }
  signedOut.set(id, at)
  return true
}
