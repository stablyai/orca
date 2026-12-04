import { join } from 'node:path'
import type { CodexManagedAccount } from '../../../../shared/agent-accounts/managed-account-types'
import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { getSystemCodexHomePath } from '../../configuration/homes/codex-home-paths'
import { readAnsweredCodexHookHashes } from '../../trust/hooks/codex-hook-hash-lookup'
import { runExclusivelyForCodexTrustConfig } from '../../trust/toml/codex-trust-config-mutation-queue'
import { runCodexHookRemovalOnTrustWorker } from '../../trust/project-trust/codex-project-trust-worker-client'
import type { CodexHookHashes } from '../../trust/hooks/codex-hook-trust-derivation'

export async function removeSavedHostCodexAccountHooks(
  accounts: readonly CodexManagedAccount[],
  shouldRemove: () => boolean
): Promise<string[]> {
  if (accounts.length === 0 || !shouldRemove()) {
    return []
  }
  const managedAccountsRoot = join(getAppEnvironment().getPath('userData'), 'codex-accounts')
  const systemCodexHomePath = getSystemCodexHomePath()
  const answered = readAnsweredCodexHookHashes()
  let knownHashes: Promise<CodexHookHashes[]> | undefined
  const failed: string[] = []
  for (const account of accounts) {
    if (!shouldRemove()) {
      break
    }
    if (account.managedHomeRuntime === 'wsl' || parseWslUncPath(account.managedHomePath)) {
      continue
    }
    const ownership = {
      candidatePath: account.managedHomePath,
      expectedAccountId: account.id,
      managedAccountsRoot,
      systemCodexHomePath
    }
    try {
      const { status } = await runCodexHookRemovalOnTrustWorker({
        mode: 'checkSavedHome',
        ownership
      })
      if (status === 'untrusted') {
        continue
      }
      if (status !== 'owned') {
        failed.push(account.managedHomePath)
        continue
      }
      const hashes = await (knownHashes ??= runCodexHookRemovalOnTrustWorker({
        mode: 'readHashes'
      }).then(({ hashes }) => {
        if (!hashes) {
          throw new Error('Codex project trust worker returned no saved hash result')
        }
        return [...answered, ...hashes]
      }))
      const cleaned = await runExclusivelyForCodexTrustConfig(
        join(account.managedHomePath, 'config.toml'),
        async () =>
          shouldRemove()
            ? runCodexHookRemovalOnTrustWorker({ mode: 'removeSavedHome', ownership, hashes })
            : null
      )
      if (cleaned && cleaned.status !== 'removed') {
        failed.push(account.managedHomePath)
      }
    } catch {
      failed.push(account.managedHomePath)
    }
  }
  return failed
}
