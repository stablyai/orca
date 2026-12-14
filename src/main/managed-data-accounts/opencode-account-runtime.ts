import { resolve } from 'node:path'
import type { ManagedDataAccountsState } from '../../shared/agent-accounts/managed-account-types'
import { isSharedOpenCodeAccountHome } from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { normalizeRuntimePathForComparison } from '../../shared/file-access/cross-platform-path'
import { isSharedOpenCodeAccount, sharedOpenCodeDataHome } from './opencode-shared-store'
import { noteProfileSignIn, noteProfileSignInForAccount } from './profile-sign-in-marks'
import { getManagedDataAccountService, type ManagedDataAccountService } from './service'

export function hasSharedOpenCodeHome(launch: object): boolean {
  const home = 'accountHome' in launch ? launch.accountHome : undefined
  return (
    typeof home === 'object' &&
    home !== null &&
    'kind' in home &&
    home.kind === 'opencode' &&
    'locator' in home &&
    typeof home.locator === 'object' &&
    home.locator !== null &&
    'kind' in home.locator &&
    home.locator.kind === 'shared'
  )
}

export function activeSharedOpenCodeAccountId(state: ManagedDataAccountsState): string | null {
  const active = state.activeAccountId
  if (!active) {
    return null
  }
  return isSharedOpenCodeAccount(state.accounts.find((a) => a.id === active)) ? active : null
}

type CachedOpenCodeEntry = { state: ManagedDataAccountsState | undefined; rev: number; sig: string }
const openCodeCache = new WeakMap<ManagedDataAccountService, CachedOpenCodeEntry>()

function activeSharedSignature(state: ManagedDataAccountsState): string {
  const id = activeSharedOpenCodeAccountId(state)
  const label = id ? (state.accounts.find((a) => a.id === id)?.label ?? '') : ''
  return `${id ?? ''}\0${label}`
}

function getCache(service: ManagedDataAccountService): CachedOpenCodeEntry {
  let entry = openCodeCache.get(service)
  if (!entry) {
    const fresh: CachedOpenCodeEntry = { state: undefined, rev: 0, sig: '' }
    entry = fresh
    openCodeCache.set(service, fresh)
    service.onChanged(() => {
      const next = service.list('opencode')
      const nextSig = activeSharedSignature(next)
      fresh.state = next
      if (nextSig !== fresh.sig) {
        fresh.sig = nextSig
        fresh.rev += 1
      }
    })
  }
  if (!entry.state) {
    entry.state = service.list('opencode')
    entry.sig = activeSharedSignature(entry.state)
  }
  return entry
}

export function cachedOpenCodeAccountsState(
  service = getManagedDataAccountService()
): ManagedDataAccountsState {
  return getCache(service).state!
}

export function cachedActiveSharedOpenCodeAccountId(
  service = getManagedDataAccountService()
): string | null {
  return activeSharedOpenCodeAccountId(cachedOpenCodeAccountsState(service))
}

const activeProfileProcesses = new Map<string, { mode: 'shared' | 'legacy'; count: number }>()

export function assertOpenCodeProfileAvailable(accountId: string, mode: 'shared' | 'legacy'): void {
  const entry = activeProfileProcesses.get(accountId.toLowerCase())
  if (entry && entry.mode !== mode) {
    throw new Error(`OpenCode profile ${accountId} is already active in ${entry.mode} mode.`)
  }
}

/** Prevents simultaneous legacy per-profile and shared OpenCode processes on the same profile. */
export function claimOpenCodeProfileProcess(
  accountId: string,
  mode: 'shared' | 'legacy'
): () => void {
  assertOpenCodeProfileAvailable(accountId, mode)
  const key = accountId.toLowerCase()
  const entry = activeProfileProcesses.get(key)
  activeProfileProcesses.set(key, { mode, count: (entry?.count ?? 0) + 1 })
  let released = false
  return () => {
    if (released) {
      return
    }
    released = true
    const current = activeProfileProcesses.get(key)
    if (!current) {
      return
    }
    if (current.count <= 1) {
      activeProfileProcesses.delete(key)
    } else {
      activeProfileProcesses.set(key, { mode: current.mode, count: current.count - 1 })
    }
  }
}

export function noteOpenCodeAuthObserved(
  agent: string,
  env: Readonly<Record<string, string>> | undefined,
  signedIn: boolean,
  preparedAccountId?: string
): void {
  if (preparedAccountId) {
    noteProfileSignInForAccount('opencode', preparedAccountId, signedIn)
    return
  }
  try {
    const root = resolve(getAppEnvironment().getPath('userData'), 'managed-data-accounts')
    if (
      env?.XDG_DATA_HOME &&
      normalizeRuntimePathForComparison(env.XDG_DATA_HOME) ===
        normalizeRuntimePathForComparison(sharedOpenCodeDataHome(root))
    ) {
      // Do not guess the live active account for unattributed shared probes.
      return
    }
  } catch {
    // Fall through to legacy profile path check.
  }
  noteProfileSignIn(agent, env, signedIn)
}

export function withOpenCodeSavedAccounts<
  T extends { accountWitness: (provider: string) => string },
  A extends {
    launchAccountId: (record: AgentSessionRecord) => string | undefined
    accountLabel: (provider: string, accountId: string) => { label: string } | undefined
    subscribeAccounts: (changed: () => void) => () => void
  }
>(sources: T, accounts: A, agyWitness: (provider: string) => string) {
  return {
    ...sources,
    ...accounts,
    launchAccountId: (r: AgentSessionRecord) => {
      if (
        (r.provider === 'opencode' || r.provider === 'opencode2') &&
        isSharedOpenCodeAccountHome(r.accountHome)
      ) {
        return cachedActiveSharedOpenCodeAccountId() ?? undefined
      }
      return accounts.launchAccountId(r)
    },
    accountLabel: (p: string, id: string) => {
      if (p === 'opencode' || p === 'opencode2') {
        const a = cachedOpenCodeAccountsState().accounts.find((e) => e.id === id)
        return a ? { label: a.label } : undefined
      }
      return accounts.accountLabel(p, id)
    },
    subscribeAccounts: (changed: () => void) => {
      const service = getManagedDataAccountService()
      const cache = getCache(service)
      let lastRev = cache.rev
      const a = accounts.subscribeAccounts(changed)
      const b = service.onChanged(() => {
        const nextRev = getCache(service).rev
        if (nextRev !== lastRev) {
          lastRev = nextRev
          changed()
        }
      })
      return () => {
        a()
        b()
      }
    },
    accountWitness: (p: string) => {
      const base = sources.accountWitness(p) + agyWitness(p)
      if (p !== 'opencode' && p !== 'opencode2') {
        return base
      }
      return `${base}:oc:${getCache(getManagedDataAccountService()).rev}`
    }
  }
}
