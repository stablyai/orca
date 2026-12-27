import { app } from 'electron'
import { compareVersions } from '../releases/updater-fallback'
import type { UpdateFeed } from '../releases/update-feed'

/** The release on offer, and what has been started for it. */
export class AvailableUpdate {
  private offeredVersion: string | null = null
  private offeredReleaseUrl: string | null = null
  private automaticOfferVersion: string | null = null
  private automaticDownloadVersion: string | null = null
  private downloadInFlight = false

  constructor(private readonly feed: UpdateFeed) {}

  get version(): string | null {
    return this.offeredVersion
  }

  get releaseUrl(): string | null {
    return this.offeredReleaseUrl
  }

  /** Guards duplicate download calls before status changes to downloading. */
  get isDownloadInFlight(): boolean {
    return this.downloadInFlight
  }

  offer(version: string): void {
    this.offeredVersion = version
    this.offeredReleaseUrl = null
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
    this.downloadInFlight = true
  }

  clearAutomaticDownload(): void {
    this.automaticOfferVersion = null
    this.automaticDownloadVersion = null
  }

  endDownload(): void {
    this.downloadInFlight = false
  }

  isAutomaticDownload(version: string | undefined): boolean {
    return this.automaticDownloadVersion !== null && this.automaticDownloadVersion === version
  }

  clear(): void {
    this.offeredVersion = null
    this.offeredReleaseUrl = null
    this.clearAutomaticDownload()
  }

  isInstallable(): boolean {
    return (
      this.offeredVersion !== null &&
      // Local and pinned builds may intentionally downgrade.
      (!this.feed.isRoutine || compareVersions(this.offeredVersion, app.getVersion()) > 0)
    )
  }
}
