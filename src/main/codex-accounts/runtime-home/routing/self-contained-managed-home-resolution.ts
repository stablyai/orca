import type { CodexManagedAccount } from '../../../../shared/agent-accounts/managed-account-types'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { getSystemCodexHomePath } from '../../../codex/configuration/homes/codex-home-paths'
import { launchAccountFencedError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import {
  ManagedCodexHomeTemporarilyUnavailableError,
  readHostCodexManagedHomeVerdict,
  type HostCodexManagedHomeVerdict
} from '../../managed-homes/host-codex-managed-home-ownership'
import type { CodexSelfContainedManagedHomeResolution } from '../runtime-home-service-types'

export type ResolvedHostLaunchHome = {
  homePath: string | null
  selfContained: {
    account: CodexManagedAccount
    resolved: CodexSelfContainedManagedHomeResolution
  } | null
}

export function sameManagedHostAccount(
  left: CodexManagedAccount | null,
  right: CodexManagedAccount | null
): boolean {
  return (
    left?.id === right?.id &&
    (left === null ||
      right === null ||
      normalizeRuntimePathForComparison(left.managedHomePath) ===
        normalizeRuntimePathForComparison(right.managedHomePath))
  )
}

export function sameLaunchHomePath(left: string | null, right: string | null): boolean {
  return (
    left === right ||
    (left !== null &&
      right !== null &&
      normalizeRuntimePathForComparison(left) === normalizeRuntimePathForComparison(right))
  )
}

export function managedHomeOwnershipOptions(
  account: CodexManagedAccount,
  managedAccountsRoot: string
) {
  return {
    candidatePath: account.managedHomePath,
    managedAccountsRoot,
    systemCodexHomePath: getSystemCodexHomePath(),
    expectedAccountId: account.id
  }
}

/** Only `untrusted` permits deselection; `indeterminate` must preserve durable state. */
export function toSelfContainedManagedHomeResolution(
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

export async function resolveSelfContainedManagedHomeAsync(
  account: CodexManagedAccount,
  managedAccountsRoot: string
): Promise<CodexSelfContainedManagedHomeResolution> {
  return toSelfContainedManagedHomeResolution(
    account,
    await readHostCodexManagedHomeVerdict(managedHomeOwnershipOptions(account, managedAccountsRoot))
  )
}

export async function resolveHostLaunchHomeReadOnlyAsync(deps: {
  getSelfContainedAccount: () => CodexManagedAccount | null
  resolveSelfContainedHomeAsync: (
    account: CodexManagedAccount
  ) => Promise<CodexSelfContainedManagedHomeResolution>
  resolveNonManagedHome: () => string | null
  resolveUntrustedFallbackHome: () => string | null
  failOnDrift?: boolean
}): Promise<ResolvedHostLaunchHome> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const account = deps.getSelfContainedAccount()
    if (!account) {
      return { homePath: deps.resolveNonManagedHome(), selfContained: null }
    }
    const resolved = await deps.resolveSelfContainedHomeAsync(account)
    if (!sameManagedHostAccount(deps.getSelfContainedAccount(), account)) {
      if (deps.failOnDrift) {
        throw launchAccountFencedError()
      }
      continue
    }
    if (resolved.kind === 'owned') {
      return { homePath: resolved.homePath, selfContained: { account, resolved } }
    }
    if (resolved.kind === 'indeterminate') {
      // Keep reads under the selected account; an unreadable home cannot imply system default.
      throw new ManagedCodexHomeTemporarilyUnavailableError()
    }
    return {
      homePath: deps.resolveUntrustedFallbackHome(),
      selfContained: { account, resolved }
    }
  }
  throw new ManagedCodexHomeTemporarilyUnavailableError()
}
