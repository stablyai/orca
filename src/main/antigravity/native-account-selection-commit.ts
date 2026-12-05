import type { ProviderRateLimits } from '../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  readStoredAntigravityQuotaEvidence,
  type AntigravityQuotaEvidence
} from './antigravity-quota-evidence'
import type { AntigravityAccountVault, StoredAntigravityAccount } from './native-account-store'
import type { AntigravityUsageReadDeps } from './native-account-usage-reading'
import type { AntigravityNativeCredential } from './native-credential-codec'
import { antigravityOAuthGrant } from './native-account-usage-schema'
export type AntigravityAccountSwitchDetails = {
  /** Native saved account displaced by the write, or null when unsigned/unsaved. */
  displacedNativeAccountId: string | null
  /** Saved selection before this operation. */
  previousSelectedAccountId: string | null
  /** True when agy's native login was written (or publication started). */
  wroteNative: boolean
}
export type AntigravityAccountSwitchedCallback = (
  previous: string | null,
  details?: AntigravityAccountSwitchDetails
) => void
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
  automaticSelection?: () => Promise<boolean>
}
export type AntigravityAccountLogin = {
  vault: AntigravityAccountVault
  current: AntigravityNativeCredential | null
}

export async function writeAntigravitySelectionCredential(
  backend: AntigravityCredentialBackend,
  selected: StoredAntigravityAccount,
  current: AntigravityNativeCredential | null,
  wrote?: () => void,
  beforeWrite?: () => void
): Promise<void> {
  try {
    await backend.write(selected.credentials, current?.contents ?? null, beforeWrite)
  } catch (error) {
    if (error instanceof Error && 'published' in error && error.published === true) {
      wrote?.()
    }
    throw error
  }
  wrote?.()
}

export function requireVerifiedLogin(result: AntigravityAccountLogin): AntigravityAccountLogin {
  if (result.vault.pendingAutomaticSelection) {
    throw new Error('Antigravity account switching could not be verified; refresh before retrying.')
  }
  return result
}
export async function commitAntigravityAccountSelection(
  id: string,
  { vault, current }: AntigravityAccountLogin,
  switched: AntigravityAccountSwitchedCallback | undefined,
  guard: AntigravitySelectionGuard | undefined,
  deps: AntigravityUsageReadDeps & {
    now: () => number
    stillIdle: () => boolean
    switchNative: (
      selected: StoredAntigravityAccount,
      current: AntigravityNativeCredential | null,
      wrote?: () => void,
      beforeWrite?: () => void
    ) => Promise<AntigravityNativeCredential>
    updateSnapshot: (vault: AntigravityAccountVault, readback: AntigravityNativeCredential) => void
  }
): Promise<AntigravityAccountLogin> {
  const selected = vault.accounts.find((account) => account.id === id)
  if (!selected) {
    throw new Error('Antigravity account was not found.')
  }
  const previousSelected = vault.selectedAccountId ?? null
  const previousNative = current
    ? (vault.accounts.find((account) => deps.matches(account, current))?.id ?? null)
    : null
  let reported = false
  const wrote = () => {
    reported = true
    switched?.(previousSelected === id ? previousNative : previousSelected, {
      displacedNativeAccountId: previousNative,
      previousSelectedAccountId: previousSelected,
      wroteNative: true
    })
  }
  let beforeWrite: (() => void) | undefined
  let publishing = false
  if (guard) {
    const pending = vault.pendingAutomaticSelection || !current
    if (
      !deps.accountSwitchingEnabled() ||
      pending ||
      !deps.stillIdle() ||
      deps.matches(selected, current)
    ) {
      throw new AntigravitySelectionSuperseded()
    }
    deps.parseCredential(selected.credentials)
    const { source, reading } = guard
    const evidence = await readStoredAntigravityQuotaEvidence(deps, source, reading, deps.now)
    const sourceAccount = vault.accounts.find((account) => account.id === source)
    const initialGrant = antigravityOAuthGrant(current)
    const sourceMatchesInitial =
      previousNative === source &&
      Boolean(sourceAccount) &&
      initialGrant !== undefined &&
      initialGrant === antigravityOAuthGrant(deps.parseCredential(sourceAccount!.credentials))
    const commit =
      evidence && sourceMatchesInitial && deps.stillIdle() && (await guard.prepare(evidence))
    if (!commit || !deps.accountSwitchingEnabled()) {
      throw new AntigravitySelectionSuperseded()
    }
    await deps.store.write({ ...vault, pendingAutomaticSelection: id })
    beforeWrite = () => {
      if (!deps.accountSwitchingEnabled() || !deps.stillIdle()) {
        throw new AntigravitySelectionSuperseded()
      }
      commit()
      // The backend may have written the login even if its own readback fails.
      publishing = true
      wrote()
    }
  }
  const readback = await deps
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
  const latestPrevious = latest.selectedAccountId ?? null
  latest.selectedAccountId = id
  delete latest.pendingAutomaticSelection
  deps.updateSnapshot(latest, readback)
  await deps.store.write(latest)
  if (!reported && latestPrevious !== id) {
    switched?.(latestPrevious)
  }
  return { vault: latest, current: readback }
}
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
  const holder = vault.accounts.find(
    (account) =>
      (account.id === pending || account.id === vault.selectedAccountId) &&
      deps.matches(account, current)
  )
  if (!holder || antigravityOAuthGrant(deps.parseCredential(holder.credentials)) !== grant) {
    return false
  }
  vault.selectedAccountId = holder.id
  delete vault.pendingAutomaticSelection
  return true
}
