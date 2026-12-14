import { resolve } from 'node:path'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import {
  isSharedDevinAccountHome,
  isSharedOpenCodeAccountHome
} from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { normalizeRuntimePathForComparison } from '../../shared/file-access/cross-platform-path'
import { isSharedOpenCodeAccount, sharedOpenCodeDataHome } from './opencode-shared-store'
import { noteProfileSignIn, noteProfileSignInForAccount } from './profile-sign-in-marks'
import { getManagedDataAccountService } from './service'

export function activeSharedOpenCodeAccountId(): string | null {
  try {
    const state = getManagedDataAccountService().snapshot('opencode')
    const active = state.accounts.find((a) => a.id === state.activeAccountId)
    return active && isSharedOpenCodeAccount(active) ? active.id : null
  } catch {
    return null
  }
}

export function activeManagedDevinAccountId(): string | null {
  try {
    return getManagedDataAccountService().snapshot('devin').activeAccountId
  } catch {
    return null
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
    launchAccountId: (r: AgentSessionRecord) =>
      (r.provider === 'opencode' || r.provider === 'opencode2') &&
      isSharedOpenCodeAccountHome(r.accountHome)
        ? (activeSharedOpenCodeAccountId() ?? undefined)
        : r.provider === 'devin' && isSharedDevinAccountHome(r.accountHome)
          ? (activeManagedDevinAccountId() ?? undefined)
          : accounts.launchAccountId(r),
    accountLabel: (p: string, id: string) => {
      if (p === 'opencode' || p === 'opencode2' || p === 'devin') {
        const provider = p === 'devin' ? 'devin' : 'opencode'
        const a = getManagedDataAccountService()
          .snapshot(provider)
          .accounts.find((e) => e.id === id)
        return a ? { label: a.label } : undefined
      }
      return accounts.accountLabel(p, id)
    },
    subscribeAccounts: (changed: () => void) => {
      const a = accounts.subscribeAccounts(changed)
      const b = getManagedDataAccountService().onChanged(changed)
      return () => {
        a()
        b()
      }
    },
    accountWitness: (p: string) => {
      const base = sources.accountWitness(p) + agyWitness(p)
      return p === 'opencode' || p === 'opencode2' || p === 'devin'
        ? `${base}:md:${getManagedDataAccountService().revision}`
        : base
    }
  }
}
