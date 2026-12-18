import type { AntigravityAccountStore, AntigravityAccountVault } from './native-account-store'
import type { AntigravityNativeCredential } from './native-credential-codec'
export type AntigravityLaunchRestore = {
  signInHoldsLogin: () => boolean
  mayHaveDrifted: (accountId: string) => boolean
  driftGeneration?: () => number
  beginSwitch?: (target: string | null) => () => void
  driftingAccountIds?: (selected: string | null, accounts: readonly { id: string }[]) => string[]
  onLoginObserved?: (id: string | null, at?: number | null, opts?: { sync?: boolean }) => void
}
export const sanitizeDriftingAccountIds = (
  raw: unknown,
  sel: string | null,
  saved: ReadonlySet<string>
): string[] =>
  sel === null || !Array.isArray(raw)
    ? []
    : [
        ...new Set(
          raw.filter((id): id is string => typeof id === 'string' && saved.has(id) && id !== sel)
        )
      ]
export const restoresAtLaunch = (
  restore: AntigravityLaunchRestore | undefined,
  vault: { selectedAccountId: string | null },
  login: { accountId: string | null } | 'unread' | null
): boolean => {
  const id = login && login !== 'unread' ? login.accountId : null
  const sel = vault.selectedAccountId
  return Boolean(restore && (!id || !sel || id === sel || restore.mayHaveDrifted(id)))
}
export const withSwitchWindow = <T>(
  restore: AntigravityLaunchRestore | undefined,
  target: string | null,
  run: () => Promise<T>
): Promise<T> => {
  const end = restore?.beginSwitch?.(target)
  return run().finally(end)
}
export async function restoreWithDriftPromotion(
  restore: AntigravityLaunchRestore,
  selectedId: string,
  run: (wrote: () => void) => Promise<unknown>
): Promise<void> {
  let wrote = false
  await run(() => {
    wrote = true
  }).catch((error: unknown) => {
    if (wrote) {
      restore.onLoginObserved?.(selectedId, null)
    }
    throw error
  })
}
export async function finalizeAdoptedLogin(
  deps: { persistVerifiedLogin: () => Promise<void> },
  adopted: {
    vault: AntigravityAccountVault
    current: AntigravityNativeCredential
    savedId: string
  },
  fingerprint: string | null,
  warn: (outcome: string, login?: AntigravityNativeCredential | null) => void,
  outcome: string
): Promise<string> {
  if (adopted.vault.selectedAccountId !== adopted.savedId) {
    throw new Error('Antigravity snapshots changed during selection; refresh before retrying.')
  }
  if (fingerprint !== null) {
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
    const latest = await store.read()
    if (!latest.selectedAccountId || latest.accounts.length === 0) {
      return
    }
    const next = restore.driftingAccountIds!(latest.selectedAccountId, latest.accounts)
    const prev = latest.driftingAccountIds ?? []
    if (prev.length === next.length && next.every((id) => prev.includes(id))) {
      return
    }
    if (next.length > 0) {
      latest.driftingAccountIds = next
    } else {
      delete latest.driftingAccountIds
    }
    await store.write(latest)
  })
}
