import {
  PLUGIN_HOST_ID_MAX_LENGTH,
  pluginWorkspaceId
} from '../../../../shared/plugins/workers/plugin-host-api-workspace-methods'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'

/**
 * The id a workspace-scoped panel is told for the workspace its tab is in: the one `workspace.list`
 * gives and every workspace method takes. Null for a workspace that only has a raw id, which
 * embeds its path and so never reaches a frame.
 */
export function pluginPanelTabWorkspaceId(
  worktreeId: string,
  identityKey: string | null | undefined
): string | null {
  const id = pluginWorkspaceId({ id: worktreeId, identityKey })
  const pathFree = id.startsWith('identity:') || parseWorkspaceKey(id)?.type === 'folder'
  return pathFree && id.length <= PLUGIN_HOST_ID_MAX_LENGTH ? id : null
}
