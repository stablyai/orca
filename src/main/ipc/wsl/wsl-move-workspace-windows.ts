/** The windows a move's workspaces are open in: a project can be spread over several. */
import type { ProjectMovePauseMessage } from '../../../shared/project/move/project-move-pause'
import { MAIN_WINDOW_KEY } from '../../../shared/window-ownership/window-claims'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { appWindowByKey } from '../../window/app-window-registry'
import { sendToAllFullWindows } from '../../window/app-window-routing'
import type { ProjectMovePauseWindow } from '../../window/renderer-relays/project-move-pause-window'

type WindowRuntime = Pick<OrcaRuntimeService, 'resolveWorkspaceIdentity' | 'windowOwnership'>

/** The window that gets the workspace's sleep notices, so the one that can confirm its pause. */
export function windowOwningWorkspace(
  runtime: WindowRuntime,
  worktreeId: string
): ProjectMovePauseWindow | null {
  const windowKey = runtime.windowOwnership.ownerOf(runtime.resolveWorkspaceIdentity(worktreeId))
  const window = appWindowByKey(windowKey)?.window
  return window ? { window, title: secondWindowTitle(runtime, windowKey) } : null
}

/** The title of the window a tab is drawn in, unless that is the main one. */
export function secondWindowTitleOfTab(
  runtime: WindowRuntime,
  worktreeId: string,
  tabId: string
): string | undefined {
  const workspace = runtime.resolveWorkspaceIdentity(worktreeId)
  return secondWindowTitle(runtime, runtime.windowOwnership.groups.ownerOfTab(workspace, tabId))
}

function secondWindowTitle(runtime: WindowRuntime, windowKey: string): string | undefined {
  return windowKey === MAIN_WINDOW_KEY
    ? undefined
    : runtime.windowOwnership.describeWindowTitle(windowKey)
}

/** The pause ended without a commit or a restart: what it slept may be shown, and so wake, again. */
export function resumeProjectMovePausedWorkspaces(worktreeIds: ReadonlySet<string>): void {
  if (worktreeIds.size > 0) {
    sendToAllFullWindows('ui:projectMovePause', {
      phase: 'resume',
      worktreeIds: [...worktreeIds]
    } satisfies ProjectMovePauseMessage)
  }
}
