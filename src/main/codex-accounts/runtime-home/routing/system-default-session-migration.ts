import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { getSystemCodexHomePath } from '../../../codex/configuration/homes/codex-home-paths'
import {
  hasCompletedCodexSessionBackfillMarker,
  markCodexSessionBackfillMarkerNeedsFullScan,
  markCodexSessionBackfillMarkerPending
} from '../../../codex/history/backfill/codex-session-backfill-marker'
import { resolveCodexSessionBackfillPaths } from '../../../codex/history/backfill/codex-session-backfill-paths'
import { resolveHostCodexSessionSourceHome } from '../../../codex/history/rollouts/codex-session-source-home'
import type { Store } from '../../../persistence/loading-store/store'
import type { SharedCodexHomeLayout } from '../shared-codex-home-layout'
import type { HostAccountSelection } from './host-account-selection'

// Reading a distro's history over 9P would boot it; the WSL lane owns those homes.
export function isHostHistorySourceInWsl(
  settings: Pick<GlobalSettings, 'codexSessionSourceHome'>
): boolean {
  // The home the lanes actually read: the setting, else the system home they fall back to.
  const sourceHome = resolveHostCodexSessionSourceHome(settings) ?? getSystemCodexHomePath()
  return parseWslUncPath(sourceHome) !== null
}

/** The history walk that System default launches in the shared mirror owe ~/.codex. */
export class SystemDefaultSessionMigration {
  private launchPending = false
  private needsFullScan = false
  private pendingTarget: string | null = null

  constructor(
    private readonly store: Pick<Store, 'getSettings'>,
    private readonly layout: Pick<SharedCodexHomeLayout, 'getRuntimeHomePath'>,
    private readonly selection: Pick<HostAccountSelection, 'isSystemDefaultRealHomeSelected'>
  ) {}

  beginLaunch(
    codexHomePath: string | null,
    options: { reattached?: boolean; launchEnv?: NodeJS.ProcessEnv } = {}
  ): boolean | null {
    // A WSL source still reaches invalidation, which records the full scan its launch will owe.
    if (
      !this.selection.isSystemDefaultRealHomeSelected() ||
      (!codexHomePath && !options.reattached) ||
      (codexHomePath &&
        normalizeRuntimePathForComparison(codexHomePath) !==
          normalizeRuntimePathForComparison(this.layout.getRuntimeHomePath()))
    ) {
      return null
    }
    // An older pass can clear launch preparation while PTY spawn awaits recovery.
    return this.recordLaunch(options.reattached && !codexHomePath ? undefined : options.launchEnv)
  }

  isEligible(): boolean {
    return (
      this.selection.isSystemDefaultRealHomeSelected() &&
      !isHostHistorySourceInWsl(this.store.getSettings())
    )
  }

  /** Notes that a launch in the mirror will write sessions; null when no walk is owed. */
  recordLaunch(launchEnv?: NodeJS.ProcessEnv): boolean | null {
    if (!this.selection.isSystemDefaultRealHomeSelected(launchEnv)) {
      return null
    }
    if (isHostHistorySourceInWsl(this.store.getSettings())) {
      // This launch's dates go unrecorded, so a later plain source must walk all history.
      markCodexSessionBackfillMarkerNeedsFullScan(
        resolveCodexSessionBackfillPaths().markerPath,
        true
      )
      return null
    }
    if (!this.launchPending) {
      const paths = resolveCodexSessionBackfillPaths(
        resolveHostCodexSessionSourceHome(this.store.getSettings())
      )
      this.needsFullScan = !hasCompletedCodexSessionBackfillMarker(
        paths.markerPath,
        paths.systemSessionsRoot
      )
      this.pendingTarget = normalizeRuntimePathForComparison(paths.systemSessionsRoot)
      this.launchPending = true
    }
    return this.preparePass()
  }

  preparePass(fullScanRequired = false, newFullScanRequest = false): boolean {
    if (isHostHistorySourceInWsl(this.store.getSettings())) {
      return false
    }
    const paths = resolveCodexSessionBackfillPaths(
      resolveHostCodexSessionSourceHome(this.store.getSettings())
    )
    const target = normalizeRuntimePathForComparison(paths.systemSessionsRoot)
    if (this.launchPending && this.pendingTarget !== target) {
      this.needsFullScan = true
      this.pendingTarget = target
    }
    this.needsFullScan ||= fullScanRequired
    if (this.needsFullScan) {
      markCodexSessionBackfillMarkerNeedsFullScan(paths.markerPath, newFullScanRequest)
    }
    // Persist launch debt so force-quit recovery resumes the bounded walk.
    const markerOwesFullScan = markCodexSessionBackfillMarkerPending(
      paths.markerPath,
      paths.systemSessionsRoot
    )
    // Carry durable full-scan demand across restarts.
    this.needsFullScan ||= markerOwesFullScan
    return this.needsFullScan
  }

  finishPass(): void {
    this.launchPending = false
    this.needsFullScan = false
    this.pendingTarget = null
  }
}
