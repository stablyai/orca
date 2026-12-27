// One workspace session that main's real layout commands write, for orcad store doubles.
import { randomUUID } from 'node:crypto'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { applyLayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-commands'
import { loadWorkspaceLayout } from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import { saveWorkspaceLayout } from '../../../../shared/workspace-layout/persistence/workspace-layout-save'
import type { LayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'

export function inMemoryLayoutSession(initial: Partial<WorkspaceSessionState> = {}) {
  let session: WorkspaceSessionState = {
    activeRepoId: null,
    activeWorktreeId: null,
    activeTabId: null,
    tabsByWorktree: {},
    terminalLayoutsByTabId: {},
    ...initial
  }
  return {
    read: (): WorkspaceSessionState => session,
    write: (next: WorkspaceSessionState): void => {
      session = next
    },
    apply: async (command: LayoutCommand) => {
      const loaded = loadWorkspaceLayout(LOCAL_EXECUTION_HOST_ID, session, nameBasedLoadContext())
      const outcome = applyLayoutCommand(loaded.layout, command, {
        mintId: randomUUID,
        mintLeafId: randomUUID,
        now: Date.now
      })
      if (!outcome.ok) {
        return outcome
      }
      session = saveWorkspaceLayout({ ...loaded, layout: outcome.model })
      return { ok: true as const, result: outcome.result }
    },
    savedBrowserPageIds: (worktreeId: string): string[] =>
      (session.browserTabsByWorktree?.[worktreeId] ?? []).flatMap((tab) => tab.pageIds ?? [tab.id])
  }
}
