import type { RuntimeWorktreeRecord } from '../../shared/worktree/catalog/runtime-worktree-contracts'
import { parseWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'

export function mayNameFolderWorkspace(selector: string): boolean {
  return selector.startsWith('path:') || selector.startsWith('name:')
}

/**
 * path: and name: also name folder workspaces. The runtime's matcher (opted in) answers with the
 * folder's key, which every command accepts; an older runtime ignores the opt-in and keeps its
 * repo-only meaning. A miss is normally left for the command to report.
 */
export async function resolveFolderWorkspaceSelector(
  selector: string,
  client: RuntimeClient,
  options: { requireMatch?: boolean } = {}
): Promise<string> {
  if (!mayNameFolderWorkspace(selector)) {
    return selector
  }
  try {
    const shown = await client.call<{ worktree: RuntimeWorktreeRecord }>('worktree.show', {
      worktree: selector,
      matchFolderWorkspaces: true
    })
    const { id } = shown.result.worktree
    return parseWorkspaceKey(id)?.type === 'folder' ? id : selector
  } catch (error) {
    if (
      !options.requireMatch &&
      error instanceof RuntimeClientError &&
      error.code === 'selector_not_found'
    ) {
      return selector
    }
    throw error
  }
}
