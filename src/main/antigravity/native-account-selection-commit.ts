import type { ProviderRateLimits } from '../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  readStoredAntigravityQuotaEvidence,
  type AntigravityQuotaEvidence
} from './antigravity-quota-evidence'
import type { AntigravityAccountVault, StoredAntigravityAccount } from './native-account-store'
import type { AntigravityUsageReadDeps } from './native-account-usage-reading'
import type { AntigravityNativeCredential } from './native-credential-codec'
import { antigravityOAuthGrant } from './native-account-usage-schema'

export class AntigravitySelectionSuperseded extends Error {}

export type AntigravitySelectionGuard = {
  source: string
  reading: ProviderRateLimits
  prepare: (evidence: AntigravityQuotaEvidence) => Promise<(() => void) | undefined>
}

export type AntigravityCredentialBackend = AntigravityUsageReadDeps['backend'] & {
  parse?(contents: string): AntigravityNativeCredential
  write(contents: string, expected: string | null, beforeWrite?: () => void): Promise<void>
  /** Prompt-free publication that honors beforeWrite at the credential boundary. */
  automaticSelection?: true
}

export type AntigravityAccountLogin = {
  vault: AntigravityAccountVault
  current: AntigravityNativeCredential | null
}

export function requireVerifiedAntigravitySelection(
  result: AntigravityAccountLogin
): AntigravityAccountLogin {
  if (result.vault.pendingAutomaticSelection) {
    throw new Error('Antigravity account switching could not be verified; refresh before retrying.')
  }
  return result
}

export async function commitAntigravityAccountSelection(
  id: string,
  { vault, current }: AntigravityAccountLogin,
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
): Promise<AntigravityAccountLogin> {
  const selected = vault.accounts.find((account) => account.id === id)
  if (!selected) {
    throw new Error('Antigravity account was not found.')
  }
  const wrote = () => switched?.(vault.selectedAccountId ?? null)
  let beforeWrite: (() => void) | undefined
  let publishing = false
  if (guard) {
    if (
      vault.pendingAutomaticSelection ||
      !deps.stillIdle() ||
      !current ||
      deps.matches(selected, current)
    ) {
      throw new AntigravitySelectionSuperseded()
    }
    deps.parseCredential(selected.credentials)
    const evidence = await readStoredAntigravityQuotaEvidence(
      deps,
      guard.source,
      guard.reading,
      deps.now
    )
    const commit = evidence && deps.stillIdle() && (await guard.prepare(evidence))
    if (!commit) {
      throw new AntigravitySelectionSuperseded()
    }
    await deps.store.write({ ...vault, pendingAutomaticSelection: id })
    beforeWrite = () => {
      if (!deps.stillIdle()) {
        throw new AntigravitySelectionSuperseded()
      }
      commit()
      // The backend may have written the login even if its own readback fails.
      publishing = true
      wrote()
    }
  }
  const { readback } = await deps
    .switchNative(selected, current, guard ? undefined : wrote, beforeWrite)
    .catch(async (error: unknown) => {
      if (guard && !publishing) {
        await deps.store.write(vault)
      }
      throw error
    })
  const latest = await deps.store.read()
  if (!latest.accounts.some((account) => account.id === id && deps.matches(account, readback))) {
    throw new Error('Antigravity snapshots changed during selection; refresh before retrying.')
  }
  latest.selectedAccountId = id
  delete latest.pendingAutomaticSelection
  deps.updateSnapshot(latest, readback)
  await deps.store.write(latest)
  return { vault: latest, current: readback }
}

/** A launch or listing may finish an interrupted selection only after seeing its saved grant. */
export function reconcilePendingAntigravitySelection(
  vault: AntigravityAccountVault,
  current: AntigravityNativeCredential | null,
  deps: Pick<AntigravityUsageReadDeps, 'parseCredential' | 'matches'>
): boolean {
  const pending = vault.pendingAutomaticSelection
  const grant = pending && current && antigravityOAuthGrant(current)
  if (!grant || !current) {
    return false
  }
  const holder = vault.accounts.find((account) => deps.matches(account, current))
  if (
    !holder ||
    (holder.id !== pending && holder.id !== vault.selectedAccountId) ||
    antigravityOAuthGrant(deps.parseCredential(holder.credentials)) !== grant
  ) {
    return false
  }
  vault.selectedAccountId = holder.id
  delete vault.pendingAutomaticSelection
  return true
}
