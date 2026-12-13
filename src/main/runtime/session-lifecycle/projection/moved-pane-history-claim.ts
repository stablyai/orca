import { getDaemonHistoryDir } from '../../../daemon/launch/daemon-launch-paths'
import { HistoryReader } from '../../../daemon/history/restoration/history-reader'
import { servesWslMovedPaneHistory } from '../../../orcad/migration/orcad-migration-wsl-destination'
import { movedPaneHistorySessionId } from '../../../persistence/migrating-orcad-catalog/terminal-history/orcad-terminal-history-installer'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { RestoredPane } from '../../terminal/recovery/restored-pane-start'
import type { RuntimeStore } from '../../construction/runtime-store-contract'

/**
 * The session a WSL move installed for this pane (its carried checkpoint, interrupted), so its
 * first start cold-restores that history once like after an app restart; undefined otherwise.
 */
export async function claimMovedPaneHistorySession(
  resolveLaunchScope: (selector: string) => Promise<{ connectionId: string | null }>,
  store: Pick<RuntimeStore, 'whenOrcadMigrationTerminalHistoryInstalled'> | null | undefined,
  { worktreeId, tabId, leafId }: RestoredPane
): Promise<string | undefined> {
  // Only a WSL host installs moved panes' history; other hosts skip the scope and meta.json reads.
  if (!servesWslMovedPaneHistory()) {
    return undefined
  }
  try {
    const workspace = await resolveLaunchScope(`id:${worktreeId}`)
    // Why never over SSH: only this host's own daemon holds the installed history.
    if (workspace.connectionId !== null) {
      return undefined
    }
    // Why: the move installs this history off the event loop; a first start must not outrun it.
    await store?.whenOrcadMigrationTerminalHistoryInstalled?.()
    const sessionId = movedPaneHistorySessionId(worktreeId, makePaneKey(tabId, leafId))
    const probe = await new HistoryReader(getDaemonHistoryDir()).probeRestorableHistoryAsync(
      sessionId
    )
    return probe.status === 'restorable' ? sessionId : undefined
  } catch {
    // Why: history is best effort; the pane still starts, only without what it showed before.
    return undefined
  }
}
