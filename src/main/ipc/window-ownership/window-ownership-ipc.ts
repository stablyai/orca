import { ipcMain } from 'electron'
import {
  OWNERSHIP_GET_CHANNEL,
  OWNERSHIP_SELECT_CHANNEL
} from '../../../shared/window-ownership/window-ownership-ipc-types'
import type { WindowOwnershipSnapshot } from '../../../shared/window-ownership/window-claims'
import { parseWorktreeHostIdentity } from '../../../shared/worktree/host-qualified-identity'
import { windowOwnershipSnapshot } from '../../runtime/window-ownership/window-ownership-reader'
import { isFullTrustWindowSender } from '../../window/app-window-registry'
import { selectWorkspace } from '../../window/ownership/workspace-selection'

function parseSelectArgs(args: unknown): {
  workspace: ReturnType<typeof parseWorktreeHostIdentity>
  focus: boolean
} | null {
  if (typeof args === 'string') {
    const workspace = parseWorktreeHostIdentity(args)
    return workspace ? { workspace, focus: true } : null
  }
  if (
    !args ||
    typeof args !== 'object' ||
    !('workspace' in args) ||
    typeof args.workspace !== 'string'
  ) {
    return null
  }
  const workspace = parseWorktreeHostIdentity(args.workspace)
  if (!workspace) {
    return null
  }
  const focus = 'focus' in args && typeof args.focus === 'boolean' ? args.focus : true
  return { workspace, focus }
}

/** Process-scoped IPC for renderer ownership snapshot reads and cross-window workspace selection. */
export function registerWindowOwnershipIpcHandlers(): void {
  ipcMain.removeHandler(OWNERSHIP_GET_CHANNEL)
  ipcMain.handle(OWNERSHIP_GET_CHANNEL, (event): WindowOwnershipSnapshot => {
    if (!isFullTrustWindowSender(event.sender)) {
      return { claims: [], ownerByWorkspace: {} }
    }
    return windowOwnershipSnapshot()
  })

  ipcMain.removeHandler(OWNERSHIP_SELECT_CHANNEL)
  ipcMain.handle(OWNERSHIP_SELECT_CHANNEL, async (event, args: unknown): Promise<boolean> => {
    if (!isFullTrustWindowSender(event.sender)) {
      return false
    }
    const parsed = parseSelectArgs(args)
    if (!parsed?.workspace) {
      return false
    }
    return selectWorkspace(parsed.workspace, { focus: parsed.focus })
  })
}
