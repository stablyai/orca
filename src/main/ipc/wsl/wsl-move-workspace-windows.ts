/** The windows a move's workspaces are open in: a project can be spread over several. */
import type {
  ProjectMovePauseMessage,
  ProjectMoveResumeWhen
} from '#shared/project/move/project-move-pause'
import { MAIN_WINDOW_KEY } from '#shared/window-ownership/window-claims'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { WorkspaceLookupsPart } from '../../runtime/workspaces/catalog/workspace-lookups-part'
import { appWindowByKey, mainWindow } from '../../window/app-window-registry'
import { sendToAllFullWindows } from '../../window/app-window-routing'
import type { ProjectMovePauseWindow } from '../../window/renderer-relays/project-move-pause-window'

type WindowRuntime = Pick<OrcaRuntimeService, 'windowOwnership'> & {
  parts: { catalog: Pick<WorkspaceLookupsPart, 'resolveWorkspaceIdentity'> }
}

/** The windows a workspace is drawn in, its owner first; none without the main window, which finishes a move. */
export function windowsDrawingWorkspace(
  runtime: WindowRuntime,
  worktreeId: string
): ProjectMovePauseWindow[] {
  const workspace = runtime.parts.catalog.resolveWorkspaceIdentity(worktreeId)
  const [owner, ...tabWindows] = runtime.windowOwnership.groups
    .windowsDrawing(workspace)
    .map((windowKey) => ({ windowKey, window: appWindowByKey(windowKey)?.window }))
  if (!owner?.window || !mainWindow()) {
    return []
  }
  return [owner, ...tabWindows].flatMap(({ windowKey, window }) =>
    window ? [{ window, title: secondWindowTitle(runtime, windowKey) }] : []
  )
}

/** The title of the window a tab is drawn in, unless that is the main one. */
export function secondWindowTitleOfTab(
  runtime: WindowRuntime,
  worktreeId: string,
  tabId: string
): string | undefined {
  const workspace = runtime.parts.catalog.resolveWorkspaceIdentity(worktreeId)
  return secondWindowTitle(runtime, runtime.windowOwnership.groups.ownerOfTab(workspace, tabId))
}

function secondWindowTitle(runtime: WindowRuntime, windowKey: string): string | undefined {
  if (windowKey === MAIN_WINDOW_KEY) {
    return undefined
  }
  // A window that just lost its claims is described by its key, which names nothing to the user.
  const title = runtime.windowOwnership.describeWindowTitle(windowKey)
  return title === windowKey ? undefined : title
}

/** The pause ended without a commit or a restart: what it slept may be shown, and so wake, again. */
export function resumeProjectMovePausedWorkspaces(
  worktreeIds: ReadonlySet<string>,
  when: ProjectMoveResumeWhen
): void {
  if (worktreeIds.size > 0) {
    sendToAllFullWindows('ui:projectMovePause', {
      phase: 'resume',
      worktreeIds: [...worktreeIds],
      when
    } satisfies ProjectMovePauseMessage)
  }
}
