import { InFlightPromiseDedupe } from '#shared/concurrency/in-flight-promise-dedupe'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import { loadTerminalHistoryTail } from '../../construction/lazy-runtime-terminal-io'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { savedLeafScrollback } from '../../session-lifecycle/projection/saved-leaf-scrollback'
import {
  buildRestoredTerminalTailSeed,
  type RestoredTerminalTailSeed
} from '../output/tail/terminal-tail-restore-seed'
import type { RuntimeLeafRecord } from '../records/runtime-terminal-state-records'
import { restoredPaneStartPlan } from './restored-pane-start'

export type SavedPaneOutputHost = {
  storedPaneBinding(leaf: RuntimeLeafRecord): string | null | undefined
  getWorkspaceSession(worktreeId: string): WorkspaceSessionState | null
  getStore(): Pick<RuntimeStore, 'parts'> | null
}

/** Loads the output saved for a pane whose terminal has not started. */
export class SavedPaneOutput {
  private readonly loads = new InFlightPromiseDedupe<RestoredTerminalTailSeed | null>()

  constructor(private readonly host: SavedPaneOutputHost) {}

  load(leaf: RuntimeLeafRecord): Promise<RestoredTerminalTailSeed | null> {
    return this.loads.run(`${leaf.tabId}::${leaf.leafId}`, () => this.read(leaf))
  }

  /** The output saved for a pane with no terminal. */
  private async read(leaf: RuntimeLeafRecord): Promise<RestoredTerminalTailSeed | null> {
    const { sessionId } = restoredPaneStartPlan(leaf, this.host.storedPaneBinding(leaf))
    const history = sessionId ? await loadTerminalHistoryTail(sessionId) : null
    if (history) {
      return history
    }
    // An SSH terminal's output is saved with its layout, not in this host's history.
    const { inline, ref } = savedLeafScrollback(
      this.host.getWorkspaceSession(leaf.worktreeId),
      leaf.tabId,
      leaf.leafId
    )
    const scrollback =
      inline ??
      (ref &&
        (await this.host.getStore()?.parts?.sessions?.readTerminalScrollbackSnapshotAsync?.(ref)))
    return scrollback ? buildRestoredTerminalTailSeed(scrollback) : null
  }
}
