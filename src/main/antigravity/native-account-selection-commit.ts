import type { ProviderRateLimits } from '../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  readStoredAntigravityQuotaEvidence,
  type AntigravityQuotaEvidence
} from './antigravity-quota-evidence'
import type { AntigravityAccountVault, StoredAntigravityAccount } from './native-account-store'
import type { AntigravityUsageReadDeps } from './native-account-usage-reading'
import type { AntigravityNativeCredential } from './native-credential-codec'

export class AntigravitySelectionSuperseded extends Error {}

export type AntigravitySelectionGuard = {
  source: string
  reading: ProviderRateLimits
  prepare: (evidence: AntigravityQuotaEvidence) => Promise<(() => void) | undefined>
}

type Reconciled = { vault: AntigravityAccountVault; current: AntigravityNativeCredential | null }

export async function commitAntigravityAccountSelection(
  id: string,
  { vault, current }: Reconciled,
  switched: ((previous: string | null) => void) | undefined,
  guard: AntigravitySelectionGuard | undefined,
  deps: AntigravityUsageReadDeps & {
    now: () => number
    stillIdle: () => boolean
    switchNative: (
      selected: StoredAntigravityAccount,
      current: AntigravityNativeCredential | null,
      wrote?: () => void,
      beforeWrite?: () => void
    ) => Promise<{ readback: AntigravityNativeCredential }>
    updateSnapshot: (vault: AntigravityAccountVault, readback: AntigravityNativeCredential) => void
  }
): Promise<Reconciled | undefined> {
  const selected = vault.accounts.find((account) => account.id === id)
  if (!selected) {
    throw new Error('Antigravity account was not found.')
  }
  const wrote = () => switched?.(vault.selectedAccountId ?? null)
  let beforeWrite: (() => void) | undefined
  if (guard) {
    if (!deps.stillIdle() || !current || deps.matches(selected, current)) {
      return undefined
    }
    const evidence = await readStoredAntigravityQuotaEvidence(
      deps,
      guard.source,
      guard.reading,
      deps.now
    )
    const commit = evidence && deps.stillIdle() && (await guard.prepare(evidence))
    if (!commit) {
      return undefined
    }
    beforeWrite = () => {
      if (!deps.stillIdle()) {
        throw new AntigravitySelectionSuperseded()
      }
      commit()
      // The backend may have written the login even if its own readback fails.
      wrote()
    }
  }
  const { readback } = await deps.switchNative(
    selected,
    current,
    guard ? undefined : wrote,
    beforeWrite
  )
  const latest = await deps.store.read()
  if (!latest.accounts.some((account) => account.id === id && deps.matches(account, readback))) {
    throw new Error('Antigravity snapshots changed during selection; refresh before retrying.')
  }
  latest.selectedAccountId = id
  deps.updateSnapshot(latest, readback)
  await deps.store.write(latest)
  return { vault: latest, current: readback }
}
