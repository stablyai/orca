import { isTerminalLeafId } from '../../../shared/workspace-layout/stable-pane-id'
import { parseRoutableExecutionHostId } from '../../../shared/execution-host/execution-host'
import { parseBotOpenTarget } from '../../../shared/window-ownership/bot-open-request'
import * as claims from '../../../shared/window-ownership/window-claims'
import { isFolderReveal, selectWorkspace } from './workspace-selection'

export type WindowSelectionOptions = {
  focus?: boolean
  tabId?: string
  leafId?: string
  portUrl?: string
  revealFolderPath?: string
}
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export async function selectWorkspaceFromRenderer(
  workspace: claims.WindowWorkspaceRef,
  options?: WindowSelectionOptions
): Promise<{ ok: boolean }> {
  if (
    !isPlainObject(workspace) ||
    typeof workspace.hostId !== 'string' ||
    typeof workspace.workspaceKey !== 'string' ||
    workspace.workspaceKey.length === 0
  ) {
    return { ok: false }
  }
  const portUrl = options?.portUrl
  if (portUrl !== undefined) {
    const host = parseRoutableExecutionHostId(workspace.hostId)
    if (
      !host ||
      host.id !== workspace.hostId ||
      host.kind === 'ssh' ||
      options?.tabId !== undefined ||
      !parseBotOpenTarget({ kind: 'web', url: portUrl, background: false })
    ) {
      return { ok: false }
    }
  }
  const path = options?.revealFolderPath
  if (path !== undefined && !isFolderReveal(workspace.hostId, options)) {
    return { ok: false }
  }
  const identity = claims.workspaceIdentityOf(workspace.hostId, workspace.workspaceKey)
  const tabId =
    typeof options?.tabId === 'string' && options.tabId.length > 0 ? options.tabId : undefined
  const leafId = options?.leafId
  if (
    leafId !== undefined &&
    (!tabId ||
      typeof leafId !== 'string' ||
      !isTerminalLeafId(leafId) ||
      path !== undefined ||
      options?.focus === false)
  ) {
    return { ok: false }
  }
  // Use the gated main-window opener registered by main-window-actions (N2).
  const ok = await selectWorkspace(identity, {
    focus: options?.focus !== false,
    ...(portUrl ? { portUrl } : {}),
    ...(path ? { revealFolderPath: path } : {}),
    ...(tabId ? { tabId } : {}),
    ...(leafId ? { leafId } : {})
  })
  return { ok }
}
