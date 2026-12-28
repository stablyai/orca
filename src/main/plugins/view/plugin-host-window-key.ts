import { relativePathInsideRoot } from '../../../shared/file-access/cross-platform-path'
import { posix, win32 } from 'node:path'
import { MAIN_WINDOW_KEY } from '../../../shared/window-ownership/window-claims'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import type { PluginViewRequestBody } from '../../../shared/plugins/view/plugin-view-protocol'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'

export function pluginHostWindowKey(
  runtime: OrcaRuntimeService,
  body: PluginViewRequestBody
): string {
  const ownership = runtime.parts.window.windowOwnership
  let key: string = MAIN_WINDOW_KEY
  if (ownership.hasNonMainOwners()) {
    if (body.kind === 'open-folder-workspace') {
      key = ownership.ownerOf(
        runtime.parts.catalog.resolveWorkspaceIdentity(folderWorkspaceKey(body.folderWorkspaceId))
      )
    } else if (body.kind === 'open-file') {
      const target = runtime.parts.catalog.peekPublishedWorkspaceFileTarget({
        workspaceId: body.worktreeId,
        relativePath: body.relativePath
      })
      if (!target) {
        throw new Error('Orca cannot resolve the workspace for this file.')
      }
      const { worktree, executionHostId } = target
      const path = worktree.path.includes('\\') && !worktree.path.includes('/') ? win32 : posix
      const filePath = path.join(worktree.path, ...body.relativePath.split(/[\\/]/))
      const ws = runtime.parts.catalog.resolveWorkspaceIdentity(worktree.id, executionHostId)
      key = ownership.groups.ownerOfFile(ws, { filePath })
    }
  }
  return key
}

export function pluginEditorWindowKey(
  runtime: OrcaRuntimeService,
  filePath: string,
  alias?: string
): string {
  const ownership = runtime.parts.window.windowOwnership
  if (!ownership.hasNonMainOwners()) {
    return MAIN_WINDOW_KEY
  }
  const target = runtime.parts.catalog.peekPublishedWorkspaceFileTarget({
    absolutePath: filePath,
    executionHostId: 'local',
    alias
  })
  if (target === null) {
    return MAIN_WINDOW_KEY
  }
  if (target === undefined) {
    throw new Error('Orca cannot resolve the workspace for this file.')
  }
  const ws = runtime.parts.catalog.resolveWorkspaceIdentity(
    target.worktree.id,
    target.executionHostId
  )
  const path =
    alias && relativePathInsideRoot(target.worktree.path, filePath) === null ? alias : filePath
  return ownership.groups.ownerOfFile(ws, { filePath: path })
}
