import type { CodexManagedAccount } from '../../../../shared/agent-accounts/managed-account-types'
import { getSystemCodexHomePath } from '../../../codex/configuration/homes/codex-home-paths'
import {
  readHostCodexManagedHomeVerdict,
  resolveHostCodexManagedHomeVerdict,
  type HostCodexManagedHomeVerdict
} from '../../managed-homes/host-codex-managed-home-ownership'
import type { CodexSelfContainedManagedHomeResolution } from '../runtime-home-service-types'

function ownershipOptions(account: CodexManagedAccount, managedAccountsRoot: string) {
  return {
    candidatePath: account.managedHomePath,
    managedAccountsRoot,
    systemCodexHomePath: getSystemCodexHomePath(),
    expectedAccountId: account.id
  }
}

function toSelfContainedManagedHomeResolution(
  account: CodexManagedAccount,
  verdict: HostCodexManagedHomeVerdict
): CodexSelfContainedManagedHomeResolution {
  if (verdict.kind === 'owned') {
    // Keep persisted spelling (such as /var on macOS) so injected CODEX_HOME remains stable.
    return { kind: 'owned', homePath: account.managedHomePath }
  }
  if (verdict.kind === 'untrusted') {
    console.warn('[codex-runtime-home] Refusing untrusted managed account home:', verdict.reason)
    return { kind: 'untrusted' }
  }
  console.warn(
    '[codex-runtime-home] Managed account home is temporarily unreadable; keeping selection:',
    verdict.error
  )
  return { kind: 'indeterminate' }
}

/** Only `untrusted` permits deselection; `indeterminate` must preserve durable state. */
export function resolveSelfContainedManagedHomeSync(
  account: CodexManagedAccount,
  managedAccountsRoot: string
): CodexSelfContainedManagedHomeResolution {
  return toSelfContainedManagedHomeResolution(
    account,
    resolveHostCodexManagedHomeVerdict(ownershipOptions(account, managedAccountsRoot))
  )
}

export async function resolveSelfContainedManagedHomeAsync(
  account: CodexManagedAccount,
  managedAccountsRoot: string
): Promise<CodexSelfContainedManagedHomeResolution> {
  return toSelfContainedManagedHomeResolution(
    account,
    await readHostCodexManagedHomeVerdict(ownershipOptions(account, managedAccountsRoot))
  )
}
