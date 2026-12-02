import {
  includedPercents,
  isIncludedQuotaExhausted,
  poolSharesQuota,
  selectConsumingAccount,
  soonestResetAt,
  type CursorConsumptionAccount,
  type CursorUsageInput
} from '../../shared/cursor-accounts/cursor-consumption'
import type {
  CursorAccountPoolState,
  CursorAccountUsageView
} from '../../shared/cursor-accounts/cursor-account-pool-state'
import { CURSOR_ON_DEMAND_BUCKET_NAME } from '../../shared/agent-usage/rate-limits/cursor-usage-buckets'
import { cursorAuthText, cursorLoginSubject, type CursorLoginSnapshot } from './cursor-credential'
import { cursorLoginSpawnGate, noteCursorLoginSelection } from './cursor-login-selection'
import type { CursorStoredAccount, CursorStoredVault } from './cursor-account-vault'
import type { CursorAccountPoolDeps } from './cursor-account-pool'

type Reading = {
  includedExhausted: boolean
  sharedPool: boolean
  resetAts: number[]
  view: CursorAccountUsageView
}

export function cursorAccountError(error: unknown): string {
  const message = error instanceof Error ? error.message : ''
  if (
    message.startsWith('Cursor ') ||
    message.startsWith('The Cursor ') ||
    message.startsWith('Could not ') ||
    message.startsWith('Saved Cursor ')
  ) {
    return message
  }
  return 'Could not update the Cursor accounts.'
}

export function cursorAccountSubject(accessToken: string): string | null {
  try {
    return cursorLoginSubject(accessToken)
  } catch {
    return null
  }
}

export function createCursorAccountBook(
  deps: Pick<
    CursorAccountPoolDeps,
    'now' | 'fetchUsage' | 'writeVault' | 'writeLogin' | 'clearLogin' | 'readLogin' | 'onState'
  >
) {
  const readings = new Map<string, Reading>()
  // The login we kept when every personal allowance was already gone.
  let keptWhenExhausted: string | null = null
  // Bumps only when a keychain write is attempted, so a failed sign-in can see one.
  let loginRevision = 0

  const entries = (vault: CursorStoredVault): CursorConsumptionAccount[] =>
    vault.accounts.map((account) => {
      const reading = readings.get(account.id)
      return {
        id: account.id,
        hasSession: account.session !== null,
        includedExhausted: account.quotaHeld || reading?.includedExhausted === true,
        sharedPool: reading?.sharedPool === true
      }
    })

  const view = (
    vault: CursorStoredVault,
    error: string | null = null,
    installedId?: string | null
  ): CursorAccountPoolState => {
    const selected = selectConsumingAccount(entries(vault))
    const consumingId =
      installedId !== undefined
        ? installedId
        : (selected ??
          (keptWhenExhausted !== null &&
          vault.accounts.some((account) => account.id === keptWhenExhausted && account.session)
            ? keptWhenExhausted
            : null))
    return {
      supported: true,
      accounts: vault.accounts.map((account) => {
        const reading = readings.get(account.id)
        return {
          id: account.id,
          email: account.email,
          displayName: account.displayName,
          hasSession: account.session !== null,
          consuming: account.id === consumingId,
          usage: reading
            ? { ...reading.view, resetsAtMs: soonestResetAt(reading.resetAts, deps.now?.()) }
            : null
        }
      }),
      consumingId,
      soonestResetAtMs: soonestResetAt(
        vault.accounts.flatMap((account) => readings.get(account.id)?.resetAts ?? []),
        deps.now?.()
      ),
      sharedPool: poolSharesQuota(entries(vault)),
      error
    }
  }

  const keepReading = (accountId: string, error: string): void => {
    const previous = readings.get(accountId)
    const resetAts = previous?.resetAts ?? []
    readings.set(accountId, {
      includedExhausted: false,
      sharedPool: previous?.sharedPool === true,
      resetAts,
      view: {
        buckets: previous?.view.buckets ?? [],
        monthlyPercent: previous?.view.monthlyPercent ?? null,
        resetsAtMs: soonestResetAt(resetAts, deps.now?.()),
        error
      }
    })
  }

  const includedResetAts = (input: CursorUsageInput): number[] => {
    const times = [
      input.monthly?.resetsAt,
      ...(input.buckets ?? [])
        .filter((bucket) => bucket.name !== CURSOR_ON_DEMAND_BUCKET_NAME)
        .map((bucket) => bucket.resetsAt)
    ]
    return times.filter((time): time is number => typeof time === 'number' && Number.isFinite(time))
  }

  const applyReading = (account: CursorStoredAccount, input: CursorUsageInput): void => {
    if (input.status !== 'ok') {
      keepReading(account.id, input.error ?? 'Could not read Cursor usage.')
      return
    }
    const sharedPool = input.sharedPool === true
    const includedExhausted = isIncludedQuotaExhausted({ ...input, sharedPool })
    const reported = includedPercents({ ...input, sharedPool })
    const resetAts = includedResetAts(input)
    if (sharedPool || (input.status === 'ok' && !includedExhausted && reported.length > 0)) {
      account.quotaHeld = false
    }
    readings.set(account.id, {
      includedExhausted,
      sharedPool,
      resetAts,
      view: {
        buckets: (input.buckets ?? []).map((bucket) => ({
          name: bucket.name,
          usedPercent: bucket.usedPercent
        })),
        monthlyPercent: input.monthly?.usedPercent ?? null,
        resetsAtMs: soonestResetAt(resetAts, deps.now?.()),
        error: null
      }
    })
  }

  const readUsage = async (vault: CursorStoredVault, ids: readonly string[]): Promise<void> => {
    await Promise.all(
      vault.accounts.map(async (account) => {
        if (!account.session || !ids.includes(account.id)) {
          return
        }
        try {
          applyReading(account, await deps.fetchUsage(account.session))
        } catch {
          keepReading(account.id, 'Could not read Cursor usage.')
        }
      })
    )
  }

  const absorb = (vault: CursorStoredVault, login: CursorLoginSnapshot | null): boolean => {
    if (!login) {
      return false
    }
    const id = cursorAccountSubject(login.accessToken)
    if (!id) {
      return false
    }
    const email = cursorAuthText(login.authInfo, 'email')
    const displayName = cursorAuthText(login.authInfo, 'displayName')
    const existing = vault.accounts.find((account) => account.id === id)
    if (!existing) {
      vault.accounts.push({ id, email, displayName, session: login, quotaHeld: false })
      return true
    }
    const changed =
      existing.session?.accessToken !== login.accessToken ||
      existing.session?.refreshToken !== login.refreshToken ||
      existing.session?.apiKey !== login.apiKey ||
      (email !== null && existing.email !== email) ||
      (displayName !== null && existing.displayName !== displayName)
    existing.session = login
    if (email) {
      existing.email = email
    }
    if (displayName) {
      existing.displayName = displayName
    }
    return changed
  }

  const install = async (
    vault: CursorStoredVault,
    login: CursorLoginSnapshot | null,
    notify: boolean
  ): Promise<void> => {
    const selected = selectConsumingAccount(entries(vault))
    const loginId = login ? cursorAccountSubject(login.accessToken) : null
    const saved = vault.accounts.filter((account) => account.session !== null)
    const kept =
      selected ??
      (saved.length === 0
        ? null
        : loginId !== null && saved.some((account) => account.id === loginId)
          ? loginId
          : (saved[0]?.id ?? null))
    if (loginId !== kept) {
      // A task that passed the gate at entry can still arrive here after a launch holds.
      await cursorLoginSpawnGate()
      loginRevision += 1
      if (kept === null) {
        if (login) {
          await deps.clearLogin(login.accessToken)
        }
      } else {
        const session = vault.accounts.find((account) => account.id === kept)?.session
        if (session) {
          await deps.writeLogin(session, login?.accessToken ?? null)
        }
      }
    }
    keptWhenExhausted = selected === null ? kept : null
    noteCursorLoginSelection(
      kept,
      new Map(vault.accounts.map((account) => [account.id, account.email])),
      notify && loginId !== kept
    )
    deps.onState?.(view(vault))
  }

  const viewInstalled = async (
    vault: CursorStoredVault,
    fallback: CursorLoginSnapshot | null,
    error: unknown
  ): Promise<CursorAccountPoolState> => {
    const current = await deps.readLogin().catch(() => fallback)
    const installedId = current ? cursorAccountSubject(current.accessToken) : null
    return view(vault, cursorAccountError(error), installedId)
  }

  return {
    entries,
    view,
    viewInstalled,
    loginRevision: () => loginRevision,
    absorb,
    install,
    forget: (id: string) => readings.delete(id),
    readUsage,
    async settle(
      vault: CursorStoredVault,
      login: CursorLoginSnapshot | null,
      notify: boolean,
      fetchIds: readonly string[] | 'all' | null
    ): Promise<CursorAccountPoolState> {
      const absorbed = absorb(vault, login)
      const ids = fetchIds === 'all' ? vault.accounts.map((account) => account.id) : fetchIds
      if (ids !== null) {
        await readUsage(vault, ids)
      }
      if (absorbed || ids !== null) {
        await deps.writeVault(vault)
      }
      try {
        await install(vault, login, notify)
      } catch (error) {
        return viewInstalled(vault, login, error)
      }
      return view(vault)
    },
    async restore(before: CursorLoginSnapshot | null): Promise<void> {
      await cursorLoginSpawnGate()
      loginRevision += 1
      const now = await deps.readLogin()
      if (!before) {
        if (now) {
          await deps.clearLogin(now.accessToken)
        }
        return
      }
      if (now?.accessToken !== before.accessToken) {
        await deps.writeLogin(before, now?.accessToken ?? null)
      }
    }
  }
}
