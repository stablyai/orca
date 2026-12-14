import { resolve } from 'node:path'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import {
  isSharedOpenCodeAccountHome,
  type AgentSessionAccountHome
} from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { normalizeRuntimePathForComparison } from '../../shared/file-access/cross-platform-path'
import { isSharedOpenCodeAccount, sharedOpenCodeDataHome } from './opencode-shared-store'
import { noteProfileSignIn, noteProfileSignInForAccount } from './profile-sign-in-marks'
import { getManagedDataAccountService, type ManagedDataAccountService } from './service'

export function activeSharedOpenCodeAccountId(): string | null {
  try {
    const state = getManagedDataAccountService().snapshot('opencode')
    const active = state.accounts.find((a) => a.id === state.activeAccountId)
    return active && isSharedOpenCodeAccount(active) ? active.id : null
  } catch {
    return null
  }
}

type SharedHistoryService = Pick<ManagedDataAccountService, 'list' | 'onChanged'> &
  Partial<Pick<ManagedDataAccountService, 'snapshot'>>

const MAX_SHARED_HISTORY = 64

/** Tracks active shared OpenCode login transitions so a failure is charged to the login active when
 *  that request ran, not the account recorded when the session originally launched. */
export function createSharedOpenCodeAccountHistory(
  getService: () => SharedHistoryService,
  now: () => number
): {
  sync(): void
  activeAt(at: number): string | null
} {
  let watched: SharedHistoryService | undefined
  let unwatch: (() => void) | undefined
  let entries: { at: number; accountId: string | null }[] = []

  const readActive = (svc: SharedHistoryService): string | null => {
    const state = svc.snapshot ? svc.snapshot('opencode') : svc.list('opencode')
    const active = state.accounts.find((a) => a.id === state.activeAccountId)
    const id = active?.id
    return id && isSharedOpenCodeAccount(active) ? id : null
  }

  const record = (svc: SharedHistoryService, at: number) => {
    const accountId = readActive(svc)
    if (entries.length === 0 || entries.at(-1)?.accountId !== accountId) {
      entries.push({ at, accountId })
      if (entries.length > MAX_SHARED_HISTORY) {
        entries = entries.slice(-MAX_SHARED_HISTORY)
      }
    }
  }

  const sync = () => {
    const svc = getService()
    if (svc !== watched) {
      unwatch?.()
      watched = svc
      entries = [{ at: -Infinity, accountId: readActive(svc) }]
      unwatch = svc.onChanged(() => record(svc, now()))
    }
  }

  return {
    sync,
    activeAt(at: number): string | null {
      sync()
      // Strict `<` so a switch triggered at `now === turnEndedAt` never re-attributes that failure.
      for (let i = entries.length - 1; i >= 0; i--) {
        if (entries[i].at < at) {
          return entries[i].accountId
        }
      }
      return entries[0]?.accountId ?? null
    }
  }
}

export function partitionManagedDataCuts<
  T extends {
    subject?: unknown
    home: AgentSessionAccountHome
    cut: { turnEndedAt: number }
    launchedAccountId?: string
  }
>(
  sharedHistory: ReturnType<typeof createSharedOpenCodeAccountHistory> | null,
  pending: readonly T[],
  accounts: readonly { id: string }[],
  active: { id: string } | undefined,
  profileOf: (home: AgentSessionAccountHome) => string | undefined
) {
  const onActive: T[] = []
  const stays: T[] = []
  const profiles = new Map<T, string>()
  for (const cut of pending) {
    const isSharedOc = Boolean(sharedHistory && isSharedOpenCodeAccountHome(cut.home))
    const id = isSharedOc
      ? (sharedHistory!.activeAt(cut.cut.turnEndedAt) ?? undefined)
      : cut.launchedAccountId
    const profile =
      cut.subject || isSharedOc ? accounts.find((a) => a.id === id)?.id : profileOf(cut.home)
    if (profile && active) {
      profiles.set(cut, profile)
      ;(profile === active.id ? onActive : stays).push(cut)
    }
  }
  return { onActive, stays, profiles }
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
        : accounts.launchAccountId(r),
    accountLabel: (p: string, id: string) => {
      if (p === 'opencode' || p === 'opencode2') {
        const a = getManagedDataAccountService()
          .snapshot('opencode')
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
      return p === 'opencode' || p === 'opencode2'
        ? `${base}:oc:${getManagedDataAccountService().revision}`
        : base
    }
  }
}
