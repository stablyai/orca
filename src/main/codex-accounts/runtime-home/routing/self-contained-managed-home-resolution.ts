import type { CodexManagedAccount } from '../../../../shared/agent-accounts/managed-account-types'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import {
  getSystemCodexHomePath,
  resolveOrcaManagedCodexHomePath
} from '../../../codex/configuration/homes/codex-home-paths'
import type { CodexSettingsPromotionHomes } from '../../../codex/configuration/settings/config-settings-promotion'
import type { CodexLaunchConfigPreparation } from '../../../codex/hooks/installation/codex-hook-launch-preparation'
import { codexHookService } from '../../../codex/hooks/installation/hook-service'
import { guardCodexHomeWrites } from '../../../codex/trust/project-trust/codex-project-trust-worker-client'
import { launchAccountFencedError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import {
  ManagedCodexHomeTemporarilyUnavailableError,
  readHostCodexManagedHomeVerdict,
  type HostCodexManagedHomeVerdict
} from '../../managed-homes/host-codex-managed-home-ownership'
import type { CodexSelfContainedManagedHomeResolution } from '../runtime-home-service-types'
import { getWslManagedHomePath } from '../wsl/wsl-managed-accounts'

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

type ManagedProbeMirrorGuard = {
  account: CodexManagedAccount
  managedAccountsRoot: string
  assertRegistered: () => void
  checkOwnership: () => Promise<void>
}

async function mirrorConfigOffMain(
  homes: CodexSettingsPromotionHomes,
  fallbackMirror: (() => boolean) | undefined,
  managedGuard?: ManagedProbeMirrorGuard
): Promise<boolean> {
  if (await codexHookService.isConfigPreparationCurrent(homes.runtimeHomePath)) {
    if (managedGuard) {
      try {
        await managedGuard.checkOwnership()
      } catch {
        return false
      }
    }
    return true
  }
  let configResult: { value: boolean } | { error: unknown } | undefined
  const guard = managedGuard
    ? guardCodexHomeWrites(
        {
          account: managedGuard.account,
          managedAccountsRoot: managedGuard.managedAccountsRoot,
          systemHome: homes.systemHomePath,
          ownershipOnly: true
        },
        managedGuard.assertRegistered
      )
    : undefined
  const configPreparation: CodexLaunchConfigPreparation = {
    ...(guard ? { guard } : {}),
    ...(managedGuard ? { check: managedGuard.checkOwnership } : {}),
    pendingMirror: () => (configResult ? null : homes),
    settle: (result) => {
      configResult ??= result
    },
    run: () => {
      if (!configResult) {
        if (managedGuard || !fallbackMirror) {
          throw launchAccountFencedError()
        }
        try {
          configResult = { value: fallbackMirror() }
        } catch (error) {
          configResult = { error }
        }
      }
      if ('error' in configResult) {
        throw configResult.error
      }
      return configResult.value
    },
    complete: () => {}
  }
  try {
    await codexHookService.prepareRuntimeHomeForLaunch(
      homes.runtimeHomePath,
      undefined,
      () => false,
      false,
      configPreparation,
      true
    )
    if (managedGuard) {
      await managedGuard.checkOwnership()
    }
  } catch {
    return false
  }
  return configResult === undefined || ('value' in configResult && configResult.value)
}

/** Sync system/managed config (and shared-mirror auth) before a catalog probe. */
export async function prepareHostCodexHomeForReadOnlyProbe(deps: {
  homePath: string
  managedAccountsRoot: string
  getAccounts: () => readonly CodexManagedAccount[]
  hasSelfContainedAccount: () => boolean
  resolveSelfContainedHomeAsync: (
    account: CodexManagedAccount
  ) => Promise<CodexSelfContainedManagedHomeResolution>
  syncMirrorResources: () => void
  syncMirrorConfigFallback: () => boolean
}): Promise<boolean> {
  const normalizedHome = normalizeRuntimePathForComparison(deps.homePath)
  const findAccount = (): CodexManagedAccount | null =>
    deps
      .getAccounts()
      .find(
        (account) =>
          account.managedHomeRuntime !== 'wsl' &&
          !getWslManagedHomePath(account) &&
          normalizeRuntimePathForComparison(account.managedHomePath) === normalizedHome
      ) ?? null
  const account = findAccount()
  if (account) {
    const systemHome = getSystemCodexHomePath()
    const assertRegistered = (): void => {
      if (
        !sameManagedHostAccount(findAccount(), account) ||
        getSystemCodexHomePath() !== systemHome
      ) {
        throw launchAccountFencedError()
      }
    }
    const checkOwnership = async (): Promise<void> => {
      assertRegistered()
      const resolved = await deps.resolveSelfContainedHomeAsync(account)
      if (
        resolved.kind !== 'owned' ||
        normalizeRuntimePathForComparison(resolved.homePath) !== normalizedHome
      ) {
        throw launchAccountFencedError()
      }
      assertRegistered()
    }
    try {
      await checkOwnership()
    } catch {
      return false
    }
    return mirrorConfigOffMain(
      { runtimeHomePath: account.managedHomePath, systemHomePath: systemHome },
      undefined,
      {
        account,
        managedAccountsRoot: deps.managedAccountsRoot,
        assertRegistered,
        checkOwnership
      }
    )
  }
  const mirrorHome = resolveOrcaManagedCodexHomePath()
  if (
    deps.hasSelfContainedAccount() ||
    normalizedHome !== normalizeRuntimePathForComparison(mirrorHome)
  ) {
    return true
  }
  deps.syncMirrorResources()
  // Launch preparation already mirrored these exact files; repeating it costs a full TOML merge.
  return mirrorConfigOffMain(
    { runtimeHomePath: mirrorHome, systemHomePath: getSystemCodexHomePath() },
    deps.syncMirrorConfigFallback
  )
}
