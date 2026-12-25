import { loadElectronAutoUpdater, type ElectronAutoUpdater } from '../electron-updater-loader'
import type { LocalBuildFeed } from '../../local-builds/local-build-feed-server'
import type { UpdateSource } from '../../../shared/updater/update-status-types'
import type { TeamUpdatePolicy } from './updater-release-policy'
import { getGenericUpdateFeedOptions } from '../updater-generic-feed-options'

/** Where electron-updater looks for updates: the release feed, a pinned build or a local one. */
export class UpdateFeed {
  source: 'release' | UpdateSource = 'release'
  // Pinned release tags still represent deliberate downgrades; bypass newer-only gates.
  isPinnedBuild = false
  isSelectingLocalBuild = false
  // Dev-channel/tag jumps permit intentional downgrade from the real release feed.
  isSelectingPinnedBuild = false
  private updater: ElectronAutoUpdater | null = null
  private localBuild: LocalBuildFeed | null = null
  // Modifier checks include prereleases but still pin a manifest-probed tag, skipping cancelled RCs.
  private includesPrereleases = false
  private teamControlsPrereleases = false

  get isRoutine(): boolean {
    return this.source === 'release' && !this.isPinnedBuild
  }

  get isSelectingBuild(): boolean {
    return this.isSelectingLocalBuild || this.isSelectingPinnedBuild
  }

  get includePrerelease(): boolean {
    return this.includesPrereleases
  }

  get loadedUpdater(): ElectronAutoUpdater | null {
    return this.updater
  }

  autoUpdater(): ElectronAutoUpdater {
    if (!this.updater) {
      this.updater = loadElectronAutoUpdater()
    }
    return this.updater
  }

  pointAt(url: string): void {
    this.autoUpdater().setFeedURL(getGenericUpdateFeedOptions(url))
  }

  useLocalBuild(build: LocalBuildFeed): void {
    this.localBuild = build
    this.source = 'local'
  }

  closeLocalBuild(): void {
    const build = this.localBuild
    this.localBuild = null
    if (build) {
      void build.close()
    }
  }

  restoreRelease(): void {
    this.closeLocalBuild()
    this.source = 'release'
    this.isPinnedBuild = false
    if (this.updater) {
      this.updater.allowDowngrade = false
      this.updater.disableDifferentialDownload = false
      // Pinned jumps enable prereleases; restore the routine channel or future checks silently opt into RC.
      this.updater.allowPrerelease = this.includesPrereleases
    }
  }

  applyTeamChannel(team: TeamUpdatePolicy | undefined, includePrerelease: boolean): void {
    const managed = Boolean(team?.updateChannel || team?.minimumVersion || team?.forceUpdates)
    if (managed || this.teamControlsPrereleases) {
      this.autoUpdater().allowPrerelease = includePrerelease
      this.teamControlsPrereleases = managed
    }
  }

  allowPrereleaseManifests(): void {
    this.autoUpdater().allowPrerelease = true
  }

  followPrereleases(): void {
    if (this.includesPrereleases) {
      return
    }
    // Allow prerelease manifests on the probed generic feed; native GitHub may select cancelled RCs without assets.
    this.allowPrereleaseManifests()
    this.includesPrereleases = true
  }
}
