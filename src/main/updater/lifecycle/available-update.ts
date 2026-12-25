import { app } from 'electron'
import { compareVersions } from '../releases/updater-fallback'
import type { UpdateFeed } from '../releases/update-feed'

/** The release on offer, and what has been started for it. */
export class AvailableUpdate {
  version: string | null = null
  releaseUrl: string | null = null
  automaticOfferVersion: string | null = null
  automaticDownloadVersion: string | null = null
  // Guard duplicate download calls before status changes to downloading.
  downloadInFlight = false

  constructor(private readonly feed: UpdateFeed) {}

  clear(): void {
    this.version = null
    this.releaseUrl = null
    this.automaticOfferVersion = null
    this.automaticDownloadVersion = null
  }

  isInstallable(): boolean {
    return (
      this.version !== null &&
      // Local and pinned builds may intentionally downgrade.
      (!this.feed.isRoutine || compareVersions(this.version, app.getVersion()) > 0)
    )
  }
}
