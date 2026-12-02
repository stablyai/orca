import { lstatSync } from 'node:fs'
import { join } from 'node:path'
import type { CodexManagedAccount } from '../../../../shared/agent-accounts/managed-account-types'
import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { resolveHostCodexManagedHomeVerdict } from '../../../codex-accounts/managed-homes/host-codex-managed-home-ownership'
import { getSystemCodexHomePath } from '../../configuration/homes/codex-home-paths'
import { readEveryKnownCodexHookHashes } from '../../trust/hooks/codex-hook-hash-lookup'
import { getInPlaceCodexHookHome } from '../../trust/hooks/codex-hook-orca-approvals'
import { runExclusivelyForCodexTrustConfig } from '../../trust/toml/codex-trust-config-mutation-queue'
import { removeRealHomeCodexHookForOptOut } from '../reconciliation/codex-real-home-hook-install'
import { withOrcaHookPathOwnership } from '../../../agent-hooks/installation/commands/managed-hook-command-ownership'

export function isRegularCodexHookFileOrAbsent(path: string): boolean {
  try {
    return lstatSync(path).isFile()
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return true
    }
    throw error
  }
}

export async function removeSavedHostCodexAccountHooks(
  accounts: readonly CodexManagedAccount[]
): Promise<string[]> {
  if (accounts.length === 0) {
    return []
  }
  const managedAccountsRoot = join(getAppEnvironment().getPath('userData'), 'codex-accounts')
  const systemCodexHomePath = getSystemCodexHomePath()
  const hashes = readEveryKnownCodexHookHashes()
  const failed: string[] = []
  for (const account of accounts) {
    if (account.managedHomeRuntime === 'wsl' || parseWslUncPath(account.managedHomePath)) {
      continue
    }
    const ownership = () =>
      resolveHostCodexManagedHomeVerdict({
        candidatePath: account.managedHomePath,
        expectedAccountId: account.id,
        managedAccountsRoot,
        systemCodexHomePath
      })
    try {
      const verdict = ownership()
      if (verdict.kind === 'untrusted') {
        continue
      }
      if (verdict.kind === 'indeterminate') {
        throw verdict.error
      }
      // Retain the configured spelling, which Codex can use in approval keys.
      const home = getInPlaceCodexHookHome(account.managedHomePath)
      const cleaned = await runExclusivelyForCodexTrustConfig(home.tomlPath, async () => {
        if (
          ownership().kind !== 'owned' ||
          !isRegularCodexHookFileOrAbsent(home.hooksJsonPath) ||
          !isRegularCodexHookFileOrAbsent(home.tomlPath)
        ) {
          return 'unavailable'
        }
        return withOrcaHookPathOwnership(() => removeRealHomeCodexHookForOptOut(hashes, home))
      })
      if (cleaned === 'unavailable') {
        failed.push(account.managedHomePath)
      }
    } catch {
      failed.push(account.managedHomePath)
    }
  }
  return failed
}
