import { app } from 'electron'
import { compareVersions } from '../releases/updater-fallback'
import type { UpdateFeed } from '../releases/update-feed'

/** The release on offer, and what has been started for it. */
export class AvailableUpdate {
  private offeredVersion: string | null = null
  private offeredReleaseUrl: string | null = null
  private offeredByRoutineFeed = false
  private currentOfferGeneration = 0
  private automaticOfferVersion: string | null = null
  private automaticDownloadVersion: string | null = null
  private missingArtifactVersion: string | null = null
  private downloadInFlight = false

  constructor(private readonly feed: UpdateFeed) {}

  get version(): string | null {
    return this.offeredVersion
  }

  get releaseUrl(): string | null {
    return this.offeredReleaseUrl
  }

  get isRoutineOffer(): boolean {
    return this.offeredByRoutineFeed
  }

  get offerGeneration(): number {
    return this.currentOfferGeneration
  }

  /** Guards duplicate download calls before status changes to downloading. */
  get isDownloadInFlight(): boolean {
    return this.downloadInFlight
  }

  get needsRecheckOnRetry(): boolean {
    return this.offeredVersion !== null && this.missingArtifactVersion === this.offeredVersion
  }

  offer(version: string): void {
    this.currentOfferGeneration += 1
    this.offeredVersion = version
    this.offeredReleaseUrl = null
    // A failed pinned download restores the routine feed but keeps its offer.
    this.offeredByRoutineFeed = this.feed.isRoutine
    this.missingArtifactVersion = null
  }

  setReleaseUrl(url: string): void {
    this.offeredReleaseUrl = url
  }

  /** Names the version a background check offered for automatic download, if any. */
  setAutomaticOffer(version: string | null): void {
    this.automaticOfferVersion = version
  }

  isAutomaticOffer(version: string): boolean {
    return this.automaticOfferVersion === version
  }

  beginDownload(version: string, automatic: boolean): void {
    this.automaticDownloadVersion = automatic ? version : null
    this.missingArtifactVersion = null
    this.downloadInFlight = true
  }

  markMissingArtifact(): void {
    this.missingArtifactVersion = this.offeredByRoutineFeed ? this.offeredVersion : null
  }

  endDownload(): void {
    this.downloadInFlight = false
  }

  clearAutomaticDownload(): void {
    this.automaticDownloadVersion = null
  }

  isAutomaticDownload(version: string | undefined): boolean {
    return this.automaticDownloadVersion !== null && this.automaticDownloadVersion === version
  }

  clear(): void {
    this.currentOfferGeneration += 1
    this.offeredVersion = null
    this.offeredReleaseUrl = null
    this.offeredByRoutineFeed = false
    this.automaticOfferVersion = null
    this.automaticDownloadVersion = null
    this.missingArtifactVersion = null
    this.downloadInFlight = false
  }

  isInstallable(): boolean {
    return (
      this.offeredVersion !== null &&
      // Local and pinned builds may intentionally downgrade.
      (!this.feed.isRoutine || compareVersions(this.offeredVersion, app.getVersion()) > 0)
    )
  }
}
