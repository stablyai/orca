import { resolveOrcaManagedCodexHomePath } from '../../../codex/configuration/homes/codex-home-paths'
import { hasCustomCodexHomeOverrideForLaunch } from '../../../codex/configuration/homes/codex-real-home-path'
import { ManagedCodexHomeTemporarilyUnavailableError } from '../../managed-homes/host-codex-managed-home-ownership'
import type { HostAccountSelection } from './host-account-selection'
import {
  resolveHostLaunchHomeReadOnlyAsync,
  type ResolvedHostLaunchHome
} from './self-contained-managed-home-resolution'

/** Tells which home a host launch or resume would use, without preparing it. */
export class HostLaunchHomeLookup {
  constructor(
    private readonly selection: Pick<
      HostAccountSelection,
      | 'clear'
      | 'getSelfContainedAccount'
      | 'isSystemDefaultRealHomeSelected'
      | 'resolveHome'
      | 'resolveHomeAsync'
    >
  ) {}

  /** Resolve the launch home without side effects for catalog reads; null means real ~/.codex. */
  resolveLaunchHome(launchEnv?: NodeJS.ProcessEnv): string | null {
    const account = this.selection.getSelfContainedAccount()
    if (!account) {
      return this.resolveNonManagedHome(launchEnv)
    }
    const resolved = this.selection.resolveHome(account)
    if (resolved.kind === 'owned') {
      return resolved.homePath
    }
    if (resolved.kind === 'indeterminate') {
      // Keep reads under the selected account; an unreadable home cannot imply system default.
      throw new ManagedCodexHomeTemporarilyUnavailableError()
    }
    return this.resolveUntrustedFallbackHome(launchEnv)
  }

  /** Resolves synchronously when no managed host account is selected, and asynchronously otherwise. */
  resolveLaunchHomeNonBlocking(
    launchEnv?: NodeJS.ProcessEnv
  ): string | null | Promise<string | null> {
    if (!this.selection.getSelfContainedAccount()) {
      return this.resolveNonManagedHome(launchEnv)
    }
    return this.resolveLaunchHomeAsync(launchEnv).then((res) => res.homePath)
  }

  resolveLaunchHomeAsync(
    launchEnv?: NodeJS.ProcessEnv,
    failOnDrift = false
  ): Promise<ResolvedHostLaunchHome> {
    return resolveHostLaunchHomeReadOnlyAsync({
      getSelfContainedAccount: () => this.selection.getSelfContainedAccount(),
      resolveSelfContainedHomeAsync: (a) => this.selection.resolveHomeAsync(a),
      resolveNonManagedHome: () => this.resolveNonManagedHome(launchEnv),
      resolveUntrustedFallbackHome: () => this.resolveUntrustedFallbackHome(launchEnv),
      failOnDrift
    })
  }

  /** Refuse unreadable homes so resume cannot silently select another account's alias (#STA-4422). */
  resolveResumeHome(): string | null {
    const selfContainedAccount = this.selection.getSelfContainedAccount()
    if (!selfContainedAccount) {
      return null
    }
    const resolved = this.selection.resolveHome(selfContainedAccount)
    if (resolved.kind === 'indeterminate') {
      throw new ManagedCodexHomeTemporarilyUnavailableError()
    }
    if (resolved.kind === 'untrusted') {
      this.selection.clear(selfContainedAccount)
      return null
    }
    return resolved.homePath
  }

  /** resolveResumeHome without sync reads on the main process. */
  async resolveResumeHomeAsync(): Promise<string | null> {
    const { homePath, selfContained } = await resolveHostLaunchHomeReadOnlyAsync({
      getSelfContainedAccount: () => this.selection.getSelfContainedAccount(),
      resolveSelfContainedHomeAsync: (account) => this.selection.resolveHomeAsync(account),
      resolveNonManagedHome: () => null,
      resolveUntrustedFallbackHome: () => null
    })
    if (selfContained?.resolved.kind === 'untrusted') {
      this.selection.clear(selfContained.account)
    }
    return homePath
  }

  private resolveUntrustedFallbackHome(env?: NodeJS.ProcessEnv): string | null {
    // Predict launch's route after deselection while leaving the selection untouched.
    return hasCustomCodexHomeOverrideForLaunch(env) ? resolveOrcaManagedCodexHomePath() : null
  }

  private resolveNonManagedHome(env?: NodeJS.ProcessEnv): string | null {
    // Avoid getRuntimeHomePath(), which creates the mirror directory.
    return this.selection.isSystemDefaultRealHomeSelected(env)
      ? null
      : resolveOrcaManagedCodexHomePath()
  }
}
