import type { Store } from '../persistence/loading-store/store'
import { beginProfileShutdownCheckpoint } from '../persistence/profile-shutdown-checkpoint'
import type { RuntimeBrowserPart } from '../runtime/browser/runtime-browser-part'
import type { TerminalViewsPart } from '../runtime/terminal/view/terminal-views-part'
import { settleRegisteredGoogleSetupRuns } from '../shutdown-hooks/core-shutdown-hooks'
import { closeSettingsFile } from '../settings-file/settings-file-startup'
import { flushOrcadProfileStoreForShutdown } from '../orcad/host-lifecycle/orcad-lifecycle'

/** Capture acquired profile resources even when activation fails before runtime construction. */
export class BackendCoreProfileShutdown {
  store?: Pick<Store, 'flushPendingOrThrowAsync' | 'flushFinalOrThrowAsync' | 'freezeWritesAsync'>
  paneGrids?: Pick<TerminalViewsPart, 'flushPaneGrids'>
  browserMetadata?: Pick<RuntimeBrowserPart, 'flushBrowserMetadataChanges'>
  /** A restart on a daemon that can't repaint trusts a quiet agent's frame only through this. */
  paintLedger?: { saveReattachedPaintLedger(): Promise<void> }

  finishDesktopRuntime?: () => Promise<void>

  private checkpointing?: Promise<void>

  readonly checkpoint = (): Promise<void> => {
    this.browserMetadata?.flushBrowserMetadataChanges()
    return (this.checkpointing ??= beginProfileShutdownCheckpoint(
      this.store,
      this.paneGrids?.flushPaneGrids()
    ))
  }

  readonly finalize = async (): Promise<void> => {
    await this.checkpointing?.catch(() => {})
    // Saved while the daemon is still connected; its disconnect runs after this cleanup.
    const [, flushed, setup] = await Promise.allSettled([
      this.paintLedger?.saveReattachedPaintLedger(),
      this.flushStore(),
      settleRegisteredGoogleSetupRuns(),
      // A slow history sweep must never hold up the final profile save.
      this.finishDesktopRuntime?.()
    ])
    if (flushed.status === 'rejected') {
      throw flushed.reason
    }
    if (setup.status === 'rejected') {
      throw setup.reason
    }
  }

  private async flushStore(): Promise<void> {
    if (this.store) {
      await closeSettingsFile(this.store)
      this.browserMetadata?.flushBrowserMetadataChanges()
      await flushOrcadProfileStoreForShutdown(this.store, this.paneGrids)
    }
  }
}
