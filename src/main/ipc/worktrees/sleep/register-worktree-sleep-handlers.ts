import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import type { WorkspaceSleepRequest } from '../../../../shared/workspace/lifecycle/workspace-sleep'
import type { WorktreeIpcContext } from '../worktree-ipc-context'
import type { RestoredPane } from '../../../runtime/terminal/recovery/restored-pane-start'

function isRestoredPane(value: unknown): value is RestoredPane {
  return (
    typeof value === 'object' &&
    value !== null &&
    'worktreeId' in value &&
    typeof value.worktreeId === 'string' &&
    'tabId' in value &&
    typeof value.tabId === 'string' &&
    'leafId' in value &&
    typeof value.leafId === 'string' &&
    (!('passive' in value) || value.passive === true)
  )
}

export function registerWorktreeSleepHandlers(
  context: WorktreeIpcContext,
  ipc: IpcHandleRegistrar
): void {
  ipc.handle('worktrees:sleep', (_event, request: WorkspaceSleepRequest) =>
    context.runtime.parts.workspaces.sleepWorkspaces({
      targets: request.targets,
      markChatsAsleep: request.markChatsAsleep,
      ...(request.hostGone === true ? { hostGone: true } : {})
    })
  )
  // Reopening during sleep must preserve the running VM.
  ipc.handle('worktrees:sleepReopened', (_event, worktreeId: string) =>
    context.runtime.parts.workspaces.noteWorkspaceReopened(worktreeId)
  )
  // Main resumes the session before the renderer attaches its spawn.
  ipc.handle('worktrees:resumeSleptPane', (_event, pane: unknown, automatic: unknown) => {
    if (!isRestoredPane(pane)) {
      throw new Error('invalid_pane')
    }
    if (automatic !== undefined && typeof automatic !== 'boolean') {
      throw new Error('invalid_automatic')
    }
    return context.runtime.parts.resume.resumeSleptPane(pane, automatic)
  })
  ipc.handle(
    'worktrees:retireStrandedSleepRecords',
    (_event, args: { worktreeId?: unknown; paneKeys?: unknown } | undefined) => {
      if (
        typeof args?.worktreeId !== 'string' ||
        !Array.isArray(args.paneKeys) ||
        !args.paneKeys.every((paneKey): paneKey is string => typeof paneKey === 'string')
      ) {
        throw new Error('invalid_sleep_record')
      }
      return context.runtime.parts.resume.retireStrandedSleepRecords(args.worktreeId, args.paneKeys)
    }
  )
}
