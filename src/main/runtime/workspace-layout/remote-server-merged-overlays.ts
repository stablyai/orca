import type { PureClientDesktopOverlay } from '../../../shared/workspace-session/pure-client-desktop-overlay'
import { mergeOverlayEntry } from './remote-server-desktop-overlay-mutate'
import type { PersistedServerOverlay } from './remote-server-desktop-overlay-parse'

type TabSelection = PureClientDesktopOverlay['tabSelectionByWorktree']

/** What windows read of each server's stored entry, merged once per change. */
export class MergedOverlays {
  /** Keyed on both parts, since each file can finish loading after a read. */
  private readonly cache = new Map<
    string,
    {
      readonly entry: PersistedServerOverlay | undefined
      readonly selection: TabSelection
      readonly merged: PureClientDesktopOverlay | null
    }
  >()

  read(
    environmentId: string,
    entry: PersistedServerOverlay | undefined,
    selection: TabSelection
  ): PureClientDesktopOverlay | null {
    const cached = this.cache.get(environmentId)
    if (cached && cached.entry === entry && cached.selection === selection) {
      return cached.merged
    }
    const merged = mergeOverlayEntry(entry, selection)
    this.cache.set(environmentId, { entry, selection, merged })
    return merged
  }

  delete(environmentId: string): void {
    this.cache.delete(environmentId)
  }

  clear(): void {
    this.cache.clear()
  }
}
