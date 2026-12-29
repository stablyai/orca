/** The windows a move's workspaces are open in: a project can be spread over several. */
import type {
  ProjectMovePauseMessage,
  ProjectMoveResumeWhen
} from '#shared/project/move/project-move-pause'
import { MAIN_WINDOW_KEY } from '#shared/window-ownership/window-claims'
import type { RuntimeWindowPart } from '../../runtime/window-ownership/runtime-window-part'
import type { WorkspaceLookupsPart } from '../../runtime/workspaces/catalog/workspace-lookups-part'
import { appWindowByKey, mainWindow } from '../../window/app-window-registry'
import { sendToAllAppRendererWindows } from '../../window/app-window-routing'
import type { ProjectMovePauseWindow } from '../../window/renderer-relays/project-move-pause-window'

type WindowRuntime = {
  parts: {
    catalog: Pick<WorkspaceLookupsPart, 'resolveWorkspaceIdentity'>
    window: Pick<RuntimeWindowPart, 'windowOwnership'>
  }
}

/** The windows a workspace is drawn in, its owner first; none without the main window, which finishes a move. */
export function windowsDrawingWorkspace(
  runtime: WindowRuntime,
  worktreeId: string
): ProjectMovePauseWindow[] {
  const workspace = runtime.parts.catalog.resolveWorkspaceIdentity(worktreeId)
  const [owner, ...tabWindows] = runtime.parts.window.windowOwnership.groups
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
  return secondWindowTitle(
    runtime,
    runtime.parts.window.windowOwnership.groups.ownerOfTab(workspace, tabId)
  )
}

function secondWindowTitle(runtime: WindowRuntime, windowKey: string): string | undefined {
  if (windowKey === MAIN_WINDOW_KEY) {
    return undefined
  }
  // A window that just lost its claims is described by its key, which names nothing to the user.
  const title = runtime.parts.window.windowOwnership.describeWindowTitle(windowKey)
  return title === windowKey ? undefined : title
}

/** The pause ended without a commit or a restart: what it slept may be shown, and so wake, again. */
export function resumeProjectMovePausedWorkspaces(
  worktreeIds: ReadonlySet<string>,
  when: ProjectMoveResumeWhen
): void {
  if (worktreeIds.size > 0) {
    sendToAllAppRendererWindows('ui:projectMovePause', {
      phase: 'resume',
      worktreeIds: [...worktreeIds],
      when
    } satisfies ProjectMovePauseMessage)
  }
}
