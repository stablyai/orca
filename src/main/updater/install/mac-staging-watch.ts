import { updaterCodedMessage } from '../../../shared/updater/updater-failure-copy'
import type { UpdateStatusPublisher } from '../lifecycle/update-status-publisher'
import { MAC_DEFERRED_STAGING_TIMEOUT_MS } from '../lifecycle/updater-state'
import { abandonDeferredMacInstall } from '../mac-install/updater-mac-install'

/** The download Squirrel is still staging on macOS, reported when it takes too long. */
export class MacStagingWatch {
  private stagingVersion: string | null = null
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly status: UpdateStatusPublisher,
    private readonly onTimeout?: () => void
  ) {}

  get version(): string | null {
    return this.stagingVersion
  }

  start(version: string): void {
    if (this.stagingVersion !== null) {
      return
    }
    this.stagingVersion = version
    this.timer = setTimeout(() => {
      this.timer = null
      abandonDeferredMacInstall()
      const { current } = this.status
      if (current.state === 'downloading' && current.version === version) {
        this.onTimeout?.()
        // Squirrel may still finish this attempt. Keep its version fenced until a native result.
        this.status.send({
          state: 'error',
          failurePhase: 'download',
          version,
          retryable: false,
          ...updaterCodedMessage('macStagingTimeout')
        })
      }
    }, MAC_DEFERRED_STAGING_TIMEOUT_MS)
  }

  finish(): string | null {
    const version = this.stagingVersion
    this.stagingVersion = null
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    return version
  }
}
