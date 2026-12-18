import type { AntigravityAccountStore, AntigravityAccountVault } from './native-account-store'
import type { AntigravityNativeCredential } from './native-credential-codec'
export type SwitchHandle = { confirmReadback: (at: number) => void; end: () => void }
export type AntigravityLaunchRestore = {
  signInHoldsLogin: () => boolean
  mayHaveDrifted: (accountId: string) => boolean
  driftGeneration?: () => number
  beginSwitch?: (target: string | null) => SwitchHandle
  driftingAccountIds?: (selected: string | null, accounts: readonly { id: string }[]) => string[]
  onLoginObserved?: (id: string | null, at?: number | null, opts?: { sync?: boolean }) => void
}
export const sanitizeDriftingAccountIds = (
  raw: unknown,
  sel: string | null,
  saved: ReadonlySet<string>
): string[] => {
  if (sel === null || !Array.isArray(raw)) {
    return []
  }
  const ok = (id: unknown): id is string => typeof id === 'string' && saved.has(id) && id !== sel
  return [...new Set(raw.filter(ok))]
}
export const restoresAtLaunch = (
  restore: AntigravityLaunchRestore | undefined,
  { selectedAccountId: sel }: { selectedAccountId: string | null },
  login: { accountId: string | null } | 'unread' | null
): boolean => {
  const id = login && login !== 'unread' ? login.accountId : null
  return Boolean(restore && (!id || !sel || id === sel || restore.mayHaveDrifted(id)))
}
export const openSwitchTracker = (
  restore: AntigravityLaunchRestore | undefined,
  target: string | null,
  existing?: SwitchHandle
) => {
  let at = restore?.driftGeneration?.()
  const sw = existing ?? restore?.beginSwitch?.(target)
  return {
    observedAt: () => at,
    onReadback: () => {
      const readAt = restore?.driftGeneration?.()
      return () => {
        if (readAt !== undefined) {
          sw?.confirmReadback(readAt)
          at = readAt
        }
      }
    },
    rethrow: (promote: boolean, error: unknown): never => {
      if (promote) {
        restore?.onLoginObserved?.(target, null)
      }
      throw error
    },
    end: sw?.end
  }
}
export const withSwitchWindow = <T>(
  restore: AntigravityLaunchRestore | undefined,
  target: string | null,
  run: (sw?: SwitchHandle) => Promise<T>
): Promise<T> => {
  const sw = restore?.beginSwitch?.(target)
  return run(sw).finally(sw?.end)
}
export async function finalizeAdoptedLogin(
  deps: { persistVerifiedLogin: () => Promise<void> },
  adopted: {
    vault: AntigravityAccountVault
    current: AntigravityNativeCredential
    savedId: string
  },
  fp: string | null,
  warn: (outcome: string, login?: AntigravityNativeCredential | null) => void,
  outcome: string
): Promise<string> {
  if (adopted.vault.selectedAccountId !== adopted.savedId) {
    throw new Error('Antigravity snapshots changed during selection; refresh before retrying.')
  }
  if (fp !== null) {
    await deps.persistVerifiedLogin()
  }
  warn(outcome, adopted.current)
  return adopted.savedId
}
export async function syncAntigravityDriftingAccounts(
  store: AntigravityAccountStore,
  withWrite: <T>(op: () => Promise<T>) => Promise<T>,
  restore: AntigravityLaunchRestore | undefined
): Promise<void> {
  if (!restore?.driftingAccountIds) {
    return
  }
  await withWrite(async () => {
    const v = await store.read()
    if (!v.selectedAccountId || !v.accounts.length) {
      return
    }
    const next = restore.driftingAccountIds!(v.selectedAccountId, v.accounts)
    const prev = v.driftingAccountIds ?? []
    if (prev.length === next.length && next.every((id) => prev.includes(id))) {
      return
    }
    delete v.driftingAccountIds
    if (next.length) {
      v.driftingAccountIds = next
    }
    await store.write(v)
  })
}
