import { isFolderRepo } from '../../../shared/repository/repo-kind'
import { WORKTREE_ID_SEPARATOR } from '../../../shared/terminal/pty/lifecycle/pty-session-id-format'
import { getRepoIdFromWorktreeId } from '../../../shared/worktree/id'
import type { LayoutApplyReply } from '../../../shared/workspace-layout/workspace-layout-command-types'
import { priorWorkspaceIdsOfProject } from '../session-tabs/chat/migrated-folder-workspace-rekey'
import type {
  RuntimeLayoutApplyRun,
  WindowLayoutCommand
} from '../terminal/layout/runtime-layout-apply'
import { startsPanes } from '../terminal/recovery/layout-command-pane-starts'
import { OrcaRuntimeWithWindowOwnership } from '../window-ownership/orca-runtime-window-ownership'

export abstract class OrcaRuntimeWithFolderProjectRelocation extends OrcaRuntimeWithWindowOwnership {
  private readonly applyingPaneStarts = new Map<WindowLayoutCommand, string>()

  override applyLayoutCommand(
    command: WindowLayoutCommand,
    run?: RuntimeLayoutApplyRun
  ): Promise<LayoutApplyReply> {
    // Sent before the window learned the project moved: writing it would revive the old workspace.
    if (command.type === 'createTerminalTab' && this.isMovedFolderWorkspace(command.workspace)) {
      return Promise.resolve({ ok: false, code: 'workspace_not_found' })
    }
    const applied = super.applyLayoutCommand(command, run)
    if ('workspace' in command && startsPanes(command)) {
      // A restartPane stops its terminal before its write and starts the pane only after it.
      this.applyingPaneStarts.set(command, command.workspace)
      const settled = () => this.applyingPaneStarts.delete(command)
      applied.then(settled, settled)
    }
    return applied
  }

  private isMovedFolderWorkspace(worktreeId: string): boolean {
    const repo = this.store?.getRepo(getRepoIdFromWorktreeId(worktreeId))
    return (
      !!this.store &&
      !!repo &&
      isFolderRepo(repo) &&
      priorWorkspaceIdsOfProject(this.store, repo.id).includes(worktreeId)
    )
  }

  /** These all hold the workspace id they began with, so the project cannot move under them. */
  override isProjectStartingPanes(repoId: string): boolean {
    return [
      ...this.paneStarter().inFlightKeys(),
      ...this.agentPaneRestartsByPaneKey,
      ...this.applyingPaneStarts.values()
    ].some((key) => key.startsWith(`${repoId}${WORKTREE_ID_SEPARATOR}`))
  }

  override async followRelocatedFolderProject(
    repoId: string,
    moves: [string, string][]
  ): Promise<void> {
    for (const [oldId, newId] of moves) {
      this.notifyWorktreeFolderRenamed(repoId, oldId, newId)
    }
    this.windowOwnership.migrateLocalWorktreeIds(moves)
    for (const [, newId] of moves) {
      this.startFailedPanesOf(newId)
    }
    try {
      await this.requireStore().flushPendingOrThrowAsync?.({
        drainToStableGeneration: false,
        trackedOnly: true
      })
      const { incomplete } = await this.rekeyMigratedWorkspaceSessions(moves)
      if (incomplete) {
        console.warn('[projects] some saved chats of a moved folder project were not moved')
      }
    } catch (error) {
      if (await this.newerOrcaChatsExcludeProject(error, repoId)) {
        return
      }
      console.warn(
        '[projects] could not move the saved chats of a moved folder project; the next start retries',
        error
      )
    }
  }
}
