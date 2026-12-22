import {
  prepareNamedCodexLaunchHome,
  type NamedLaunchOptions
} from './runtime-home/routing/named-codex-launch-home'
import type { TargetAccount } from '../runtime/agent-session/launch/structured-agent-account-route'
import type { Store } from '../persistence/loading-store/store'
import { CodexRuntimeHomeAuthSync } from './runtime-home/credentials/runtime-home-service-auth-sync'

export class CodexRuntimeHomeService extends CodexRuntimeHomeAuthSync {
  constructor(store: Store) {
    super(store)
    this.safeRecoverInterruptedRuntimeAuthOperation()
    this.safeMigrateLegacySharedAuth()
    this.safeMigrateLegacyManagedState()
    this.safeMigrateLegacyActiveHomePointer()
    this.initializeLastSyncedState()
    this.safeSyncForCurrentSelection()
  }

  prepareNamedCodexLaunch(
    target: TargetAccount,
    launchEnv: NodeJS.ProcessEnv | undefined,
    options: NamedLaunchOptions
  ): Promise<string | null> {
    return prepareNamedCodexLaunchHome(target, launchEnv, options, {
      settings: () => this.store.getSettings(),
      resolve: (account) => this.resolveSelfContainedManagedHomeAsync(account),
      stillOwned: (account) => this.resolveSelfContainedManagedHome(account).kind === 'owned',
      prepared: (home, shared) => this.accountHistoryPasses.isPreparedForLaunch(home, shared),
      prepareHistory: (home) => this.prepareAccountHistory(home, { forLaunch: true })
    })
  }
}
