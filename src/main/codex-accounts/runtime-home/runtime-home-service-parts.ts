import { CodexAccountHistoryPasses } from '../../codex/history/shared-store/codex-account-history-passes'
import type { Store } from '../../persistence/loading-store/store'
import { SharedMirrorBaseline } from './credentials/shared-mirror-baseline'
import { SharedMirrorUpkeep } from './credentials/shared-mirror-upkeep'
import { SharedRuntimeAuthFile } from './credentials/shared-runtime-auth-file'
import { SharedRuntimeAuthProvenance } from './credentials/shared-runtime-auth-provenance'
import { SystemDefaultAuthMirror } from './credentials/system-default-auth-mirror'
import { isCodexHistorySharedAcrossAccounts } from './routing/codex-history-sharing'
import { HostAccountHistory } from './routing/host-account-history'
import { HostAccountSelection } from './routing/host-account-selection'
import { HostHomeLookup } from './routing/host-home-lookup'
import { HostLaunchHomeLookup } from './routing/host-launch-home-lookup'
import { HostSelectionSync } from './routing/host-selection-sync'
import { LaunchHomePreparation } from './routing/launch-home-preparation'
import { ManagedHomeLaunch } from './routing/managed-home-launch'
import { PinnedHostHomes } from './routing/pinned-host-homes'
import { ReadOnlyProbeHomes } from './routing/read-only-probe-homes'
import { SystemDefaultSessionMigration } from './routing/system-default-session-migration'
import { SharedCodexHomeLayout } from './shared-codex-home-layout'
import { LegacyWslAuthDrains } from './wsl/legacy-wsl-auth-drains'
import { WslAccountHistory } from './wsl/wsl-account-history'
import { WslCodexHomes } from './wsl/wsl-codex-homes'
import { getWslManagedHomePath } from './wsl/wsl-managed-accounts'

export type CodexRuntimeHomeParts = ReturnType<typeof createCodexRuntimeHomeParts>

/** Builds the service's collaborators and hands each one the others it needs. */
export function createCodexRuntimeHomeParts(store: Store) {
  const layout = new SharedCodexHomeLayout()
  const provenance = new SharedRuntimeAuthProvenance(layout)
  const runtimeAuth = new SharedRuntimeAuthFile(layout, provenance)
  const systemAuthMirror = new SystemDefaultAuthMirror(layout, provenance, runtimeAuth)
  const baseline = new SharedMirrorBaseline(runtimeAuth, provenance)
  const selection = new HostAccountSelection(store, layout, baseline)
  const mirrorUpkeep = new SharedMirrorUpkeep({
    store,
    layout,
    runtimeAuth,
    provenance,
    systemAuthMirror,
    baseline,
    selection
  })

  const historyPasses = new CodexAccountHistoryPasses({
    sharedHomes: () =>
      isCodexHistorySharedAcrossAccounts(store.getSettings())
        ? selection.getTrustedHostHomes()
        : null,
    wslHomeCount: () =>
      store.getSettings().codexManagedAccounts.filter((account) => getWslManagedHomePath(account))
        .length
  })
  const history = new HostAccountHistory(store, selection, historyPasses)
  const sessionMigration = new SystemDefaultSessionMigration(store, layout, selection)

  const wslHomes = new WslCodexHomes(store)
  const legacyWslDrains = new LegacyWslAuthDrains(store)

  const selectionSync = new HostSelectionSync({
    store,
    layout,
    runtimeAuth,
    systemAuthMirror,
    baseline,
    selection,
    history
  })
  const launchHomes = new HostLaunchHomeLookup(selection)
  const pins = new PinnedHostHomes({ store, selection, history, historyPasses })
  const launch = new LaunchHomePreparation({
    store,
    layout,
    selection,
    selectionSync,
    launchHomes,
    managedHomes: new ManagedHomeLaunch(selection, baseline),
    mirrorUpkeep,
    history,
    historyPasses,
    sessionMigration,
    wslHomes,
    wslHistory: new WslAccountHistory(store),
    legacyWslDrains,
    pins
  })

  return {
    pins,
    layout,
    systemAuthMirror,
    selection,
    mirrorUpkeep,
    historyPasses,
    history,
    sessionMigration,
    legacyWslDrains,
    selectionSync,
    launchHomes,
    launch,
    hostHomes: new HostHomeLookup(store, layout, selection),
    probeHomes: new ReadOnlyProbeHomes({
      store,
      layout,
      selection,
      selectionSync,
      mirrorUpkeep,
      wslHomes
    })
  }
}
