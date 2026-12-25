import type { CodexAccountSelectionTarget } from '../../../../shared/agent-accounts/codex/codex-selection-lane'
import {
  getSystemCodexHomePath,
  syncSystemCodexResourcesIntoManagedHome
} from '../../../codex/configuration/homes/codex-home-paths'
import { hasRecordedLegacySharedCodexPane } from '../../../codex/configuration/homes/codex-pane-account-registry'
import { syncSystemConfigIntoManagedCodexHome } from '../../../codex/configuration/settings/codex-config-mirror'
import type { Store } from '../../../persistence/loading-store/store'
import { normalizeCodexRuntimeSelection } from '../../account-management/runtime-selection'
import type { SharedMirrorUpkeep } from '../credentials/shared-mirror-upkeep'
import type { CodexRateLimitHomeResolution } from '../runtime-home-service-types'
import type { SharedCodexHomeLayout } from '../shared-codex-home-layout'
import type { WslCodexHomes } from '../wsl/wsl-codex-homes'
import type { HostAccountSelection } from './host-account-selection'
import type { HostSelectionSync } from './host-selection-sync'
import { prepareHostCodexHomeForReadOnlyProbe } from './self-contained-managed-home-resolution'

/** Readies homes for processes that only read from Codex: usage polls and catalog servers. */
export class ReadOnlyProbeHomes {
  constructor(
    private readonly deps: {
      store: Pick<Store, 'getSettings'>
      layout: Pick<SharedCodexHomeLayout, 'getManagedAccountsRoot' | 'getRuntimeHomePath'>
      selection: HostAccountSelection
      selectionSync: Pick<HostSelectionSync, 'sync'>
      mirrorUpkeep: Pick<
        SharedMirrorUpkeep,
        'copyLoginIntoEmptySystemHome' | 'refreshLoginForRetainedPanes'
      >
      wslHomes: Pick<WslCodexHomes, 'getRateLimitHome'>
    }
  ) {}

  // A skipped poll needs a distinct result: null routes the fetcher to system default (#STA-4422).
  async prepareForRateLimitFetch(
    target?: CodexAccountSelectionTarget,
    pinnedWslDistro?: string
  ): Promise<CodexRateLimitHomeResolution> {
    if (target?.runtime === 'wsl') {
      return this.deps.wslHomes.getRateLimitHome(target, pinnedWslDistro)
    }
    const selfContainedAccount = this.deps.selection.getSelfContainedAccount()
    if (selfContainedAccount) {
      const resolved = await this.deps.selection.resolveHomeAsync(selfContainedAccount)
      const current = this.deps.selection.getSelfContainedAccount()
      if (
        current?.id !== selfContainedAccount.id ||
        current.managedHomePath !== selfContainedAccount.managedHomePath
      ) {
        return { kind: 'skip' }
      }
      if (resolved.kind === 'owned') {
        // Quota probes read account auth in place; resource synchronization belongs to launch prep.
        return {
          kind: 'ready',
          codexHomePath: resolved.homePath,
          readingAccount: { accountId: selfContainedAccount.id, runtime: 'host', wslDistro: null }
        }
      }
      if (resolved.kind === 'indeterminate') {
        return { kind: 'skip' }
      }
      this.deps.selection.clear(selfContainedAccount)
    }
    if (this.deps.selection.isSystemDefaultRealHomeSelected()) {
      this.deps.mirrorUpkeep.copyLoginIntoEmptySystemHome()
      if (hasRecordedLegacySharedCodexPane()) {
        this.deps.mirrorUpkeep.refreshLoginForRetainedPanes()
      }
      // Pin the native home so nested Orca cannot inherit a managed-home OAuth conflict (#5370).
      return {
        kind: 'ready',
        codexHomePath: getSystemCodexHomePath(),
        readingAccount: { accountId: null, runtime: 'host', wslDistro: null }
      }
    }
    this.deps.selectionSync.sync()
    syncSystemCodexResourcesIntoManagedHome()
    syncSystemConfigIntoManagedCodexHome()
    const codexHomePath = this.deps.layout.getRuntimeHomePath()
    // With no host account selected, the sync just gave the mirror System default's login.
    return normalizeCodexRuntimeSelection(this.deps.store.getSettings()).host === null
      ? {
          kind: 'ready',
          codexHomePath,
          readingAccount: { accountId: null, runtime: 'host', wslDistro: null }
        }
      : { kind: 'ready', codexHomePath }
  }

  /** Sync config (and shared-mirror auth) for catalog probes; per-account homes keep their own auth. */
  prepareForAppServer(homePath: string, launchEnv?: NodeJS.ProcessEnv): Promise<boolean> {
    return prepareHostCodexHomeForReadOnlyProbe({
      homePath,
      managedAccountsRoot: this.deps.layout.getManagedAccountsRoot(),
      getAccounts: () => this.deps.store.getSettings().codexManagedAccounts,
      hasSelfContainedAccount: () => this.deps.selection.getSelfContainedAccount() !== null,
      resolveSelfContainedHomeAsync: (account) => this.deps.selection.resolveHomeAsync(account),
      syncMirrorResources: () => {
        this.deps.selectionSync.sync(launchEnv)
        syncSystemCodexResourcesIntoManagedHome()
      },
      syncMirrorConfigFallback: () => syncSystemConfigIntoManagedCodexHome()
    })
  }
}
