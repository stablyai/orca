import { win32 as pathWin32 } from 'node:path'
import type { resolveHostCodexManagedHomeVerdict } from '../../../codex-accounts/managed-homes/host-codex-managed-home-ownership'
import type { CodexTrustGrantLedgerHome } from '../../trust/grants/codex-trust-grant-ledger'
import type { CodexHookHashes } from '../../trust/hooks/codex-hook-trust-derivation'
import type { CodexWslRuntimeHookInstallPlan } from './codex-wsl-hook-install-plan'

type Ownership = Parameters<typeof resolveHostCodexManagedHomeVerdict>[0]

export type CodexHookRemovalRequest =
  | { mode: 'readHashes' }
  | { mode: 'checkSavedHome'; ownership: Ownership }
  | {
      mode: 'removeSavedHome'
      ownership: Ownership
      hashes: CodexHookHashes[]
      ledgerHome?: { home: CodexTrustGrantLedgerHome | null }
    }
  | {
      mode: 'removeWslHome'
      plan: CodexWslRuntimeHookInstallPlan
      ledgerHome?: { home: CodexTrustGrantLedgerHome | null }
    }

export type CodexHookRemovalResult = {
  status?: 'owned' | 'untrusted' | 'indeterminate' | 'removed' | 'unavailable'
  hashes?: CodexHookHashes[]
  removedLedgerHome?: boolean
}

type CodexHookHomeRemoval = Extract<
  CodexHookRemovalRequest,
  { mode: 'removeSavedHome' | 'removeWslHome' }
>

export function getCodexHookRemovalHome(request: CodexHookHomeRemoval): string
export function getCodexHookRemovalHome(request: CodexHookRemovalRequest): string | undefined
export function getCodexHookRemovalHome(request: CodexHookRemovalRequest): string | undefined {
  if (request.mode === 'removeSavedHome') {
    return request.ownership.candidatePath
  }
  if (request.mode === 'removeWslHome') {
    return pathWin32.dirname(request.plan.tomlPath)
  }
  return undefined
}
