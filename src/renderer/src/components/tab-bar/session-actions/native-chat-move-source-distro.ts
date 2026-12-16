import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { getCachedLocalProjectRuntimeWslContext } from '@/runtime/hosts/preflight/local-preflight-context-cache'
import type { LocalProjectRuntimeWslContext } from '@/runtime/hosts/preflight/local-preflight-context-cache'
import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import { worktreeMoveWslDistroFrom } from '../../right-sidebar/ai-vault/session-list/ai-vault-move-destination-distro'
import { parseWslUncPath } from '../../../../../shared/file-access/wsl-paths'
import { folderIdOfSelector } from '../../../../../shared/workspace/identity/workspace-scope'

/** The WSL distro the host filed an open chat under. The host files a chat by the workspace it
 *  runs in, with the rule the Move picker reads destinations by, so the tab's workspace gives it.
 *  Null: native. Undefined: unknown (the project's runtime needs repair, or the folder is gone). */
export function chatMoveSourceWslDistroFrom(
  state: Pick<AppState, 'projects' | 'settings' | 'repos' | 'folderWorkspaces'>,
  workspaceId: string,
  appPlatform: NodeJS.Platform,
  wslContext: LocalProjectRuntimeWslContext
): string | null | undefined {
  const folderId = folderIdOfSelector(workspaceId)
  if (folderId === undefined) {
    return worktreeMoveWslDistroFrom(state, workspaceId, appPlatform, wslContext)
  }
  const folder = selectFolderWorkspaces(state).find((workspace) => workspace.id === folderId)
  return folder ? (parseWslUncPath(folder.folderPath)?.distro ?? null) : undefined
}

/** Read only while `workspaceId` is set, so tabs that offer no move do no runtime reads. */
export function useNativeChatMoveSourceDistro(
  workspaceId: string | null
): string | null | undefined {
  return useAppStoreFields(['projects', 'settings', 'repos', 'folderWorkspaces'], (state) =>
    workspaceId === null
      ? undefined
      : chatMoveSourceWslDistroFrom(
          state,
          workspaceId,
          getRendererAppPlatform(),
          getCachedLocalProjectRuntimeWslContext()
        )
  )
}
