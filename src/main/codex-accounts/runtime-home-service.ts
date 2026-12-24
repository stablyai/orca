import {
  prepareNamedCodexLaunchHome,
  type NamedLaunchOptions
} from './runtime-home/routing/named-codex-launch-home'
import type { TargetAccount } from '../runtime/agent-session/launch/structured-agent-account-route'
import { resolveHostLaunchHomeReadOnlyAsync } from './runtime-home/routing/self-contained-managed-home-resolution'
import type { Store } from '../persistence/loading-store/store'
import { LegacyCodexHomeMigration } from './runtime-home/legacy-host/legacy-codex-home-migration'
import { CodexRuntimeHomeLaunch } from './runtime-home/routing/runtime-home-service-launch'

export class CodexRuntimeHomeService extends CodexRuntimeHomeLaunch {
  constructor(store: Store) {
    super(store)
    this.safeRecoverInterruptedRuntimeAuthOperation()
    const legacyMigration = new LegacyCodexHomeMigration(store, this.homeLayout)
    legacyMigration.migrateSharedAuth()
    legacyMigration.migrateManagedState()
    legacyMigration.migrateActiveHomePointer()
    this.initializeLastSyncedState()
    this.safeSyncForCurrentSelection()
  }

  /** resolveSelectedHostAccountCodexHomePathForResume without sync reads on the main process. */
  async resolveSelectedHostAccountCodexHomePathForResumeAsync(): Promise<string | null> {
    const { homePath, selfContained } = await resolveHostLaunchHomeReadOnlyAsync({
      getSelfContainedAccount: () => this.getSelfContainedManagedHostAccount(),
      resolveSelfContainedHomeAsync: (account) =>
        this.resolveSelfContainedManagedHomeAsync(account),
      resolveNonManagedHome: () => null,
      resolveUntrustedFallbackHome: () => null
    })
    if (selfContained?.resolved.kind === 'untrusted') {
      this.clearSelfContainedManagedSelection(selfContained.account)
    }
    return homePath
  }

  prepareNamedCodexLaunch(
    target: TargetAccount,
    launchEnv: NodeJS.ProcessEnv | undefined,
    options: NamedLaunchOptions
  ): Promise<string | null> {
    return prepareNamedCodexLaunchHome(target, launchEnv, options, {
      settings: () => this.store.getSettings(),
      resolve: (account) => this.resolveSelfContainedManagedHomeAsync(account),
      managedAccountsRoot: this.homeLayout.getManagedAccountsRoot(),
      prepared: (home, shared) => this.accountHistoryPasses.isPreparedForLaunch(home, shared),
      prepareHistory: (home, shared, beforePass) =>
        this.accountHistoryPasses.run(home, shared, { forLaunch: true, beforePass })
    })
  }
}
