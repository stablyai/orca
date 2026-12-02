import {
  readCodexTrustGrantLedgerHomeMatchingStamp,
  type CodexTrustGrantHost
} from './codex-trust-grant-host'
import type { CodexTrustGrantBinaryStamp } from './codex-trust-grant-ledger'
import { getCodexHookTrustSignature } from '../../hooks/definitions/codex-hook-identity'
import type { CodexTrustEntry } from '../toml/config-toml-trust'
import { readCodexHookTrustSnapshot } from '../toml/config-toml-hook-trust-async'
import { removeSelfComputedMatchingTrustEntries } from '../hooks/codex-hook-trust-cleanup'
import {
  computeCodexTrustKey as computeTrustKey,
  normalizeCodexHookTrustLookupKey as normalizeHookTrustKeyForLookup
} from '../identity/codex-trust-identity'

export type CodexManagedTrustGrantPlan = {
  /** Host-visible home (UNC for WSL), used for ledger keys and config reads. */
  runtimeHomePath: string
  /** Host-visible, including for guest runtimes. */
  tomlPath: string
  managedCommand: string
  managedEntries: readonly CodexTrustEntry[]
  host: CodexTrustGrantHost
}

export type ExpectedManagedEntry = {
  entry: CodexTrustEntry
  normalizedKey: string
  signature: string
}

export function buildExpectedEntries(plan: CodexManagedTrustGrantPlan): ExpectedManagedEntry[] {
  return plan.managedEntries.map((entry) => ({
    entry,
    normalizedKey: normalizeHookTrustKeyForLookup(computeTrustKey(entry)),
    signature: getCodexHookTrustSignature(entry)
  }))
}

// Clear conflicting Windows separator aliases before canonical RPC writes.
// Managed homes restore fallback trust on failure; never clear matching ~/.codex records here.
export function removeSelfComputedTrustBeforeGrant(
  plan: CodexManagedTrustGrantPlan
): Promise<void> {
  return removeSelfComputedMatchingTrustEntries(plan.tomlPath, plan.managedEntries)
}

/** Reuse grants only while the binary, hook identity and current config match. */
export async function findLedgerGrant(
  plan: CodexManagedTrustGrantPlan,
  expected: ExpectedManagedEntry[],
  currentStamp: CodexTrustGrantBinaryStamp | null
): Promise<CodexTrustEntry[] | null> {
  const home = await readCodexTrustGrantLedgerHomeMatchingStamp(plan.runtimeHomePath, currentStamp)
  if (!home) {
    return null
  }
  let trustStates: ReturnType<Awaited<ReturnType<typeof readCodexHookTrustSnapshot>>['entries']>
  try {
    trustStates = (await readCodexHookTrustSnapshot(plan.tomlPath)).entries()
  } catch {
    return null
  }
  const entries: CodexTrustEntry[] = []
  for (const { entry, normalizedKey, signature } of expected) {
    const recorded = home.entries[normalizedKey]
    if (!recorded || recorded.signature !== signature) {
      return null
    }
    if (trustStates.get(normalizedKey)?.trustedHash !== recorded.trustedHash) {
      return null
    }
    entries.push({ ...entry, trustedHash: recorded.trustedHash })
  }
  return entries
}
