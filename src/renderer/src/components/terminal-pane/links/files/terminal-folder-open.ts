import { useAppStore } from '@/store/index'
import { activateAndRevealWorkspaceWithOutcome } from '@/lib/workspace/activation/worktree-activation'
import { getRelativePathInsideRoot } from '@/lib/path'
import { isWorkspaceSelected } from '@/lib/workspace/ownership/active-workspace-host'
import {
  currentWindowKey,
  isCurrentTabWindowWorkspace,
  ownerWindowKeyOfWorkspace,
  workspaceRefForRenderer
} from '@/lib/workspace/ownership/window-ownership-client'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import {
  isHostWorkspaceRoot,
  revealHostWorkspaceRoot,
  type HostWorkspaceFile
} from '@/lib/files/open/terminal-host-workspace-file'
import type { FileOpenFailure } from '@/lib/files/open/terminal-file-open-failure'
import {
  getTerminalFileContext,
  type TerminalFileContext
} from '../../host-files/terminal-file-path-mapping'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { appStoreActions } from '@/store/actions'
import { chatScratchFileAddress } from '@/runtime/files/addressing/runtime-chat-scratch-file-address'
import { isFloatingWorkspaceId } from '../../../../../../shared/workspace/identity/floating-workspace-worktree'

/** The explorer only reveals inside the worktree it shows, so switch to the folder's owner first. */
function revealFolderInWorktree(
  worktreeId: string,
  executionHostId: ExecutionHostId,
  folderPath: string,
  onFailure: (failure: FileOpenFailure) => void
): void {
  // Why the host too: workspace IDs repeat across hosts, so a same-ID local twin is not the owner.
  if (!isWorkspaceSelected(useAppStore.getState(), { worktreeId, executionHostId })) {
    const outcome = activateAndRevealWorkspaceWithOutcome(worktreeId, { executionHostId })
    if ('refused' in outcome) {
      // Why: a blocked folder workspace already said why; a second toast would repeat it.
      if (!outcome.refused.failureNotified) {
        onFailure({ verdict: 'unavailable' })
      }
      return
    }
  }
  useAppStore.getState().revealInExplorer(worktreeId, folderPath)
}

type FolderOpenArgs = {
  folderPath: string
  worktreeId: string
  worktreePath: string
  hostWorkspaceFile: HostWorkspaceFile | null
  runtimeEnvironmentId?: string | null
  sourceHostId: ExecutionHostId
  /** The user asked for the OS file manager, or the folder is not on the workspace's host. */
  openWithSystemDefault: boolean
  systemOpenOwnerHostId: ExecutionHostId | null
  isCurrentRequest: () => boolean
  onFailure: (failure: FileOpenFailure) => void
}

async function openFolderWithSystem(
  folderPath: string,
  owner: ExecutionHostId,
  onFailure: FolderOpenArgs['onFailure']
): Promise<void> {
  let opened = false
  try {
    opened = await window.api.shell.openFilePath(folderPath, owner, undefined, {
      directoryOnly: true
    })
  } catch {
    opened = false
  }
  if (!opened) {
    onFailure({ verdict: 'unavailable' })
  }
}

/** Only the runtime knows its own scratch root, so a folder that merely looks like one is refused. */
async function isListableScratchFolder(
  host: TerminalFileContext,
  folderPath: string
): Promise<boolean> {
  const address = chatScratchFileAddress(folderPath)
  // Why not over SSH: a runtime serves only its own computer's chats.
  if (!address || !host.sourceHostResolved || host.connectionId) {
    return false
  }
  const { worktreeSelector: worktree, relativePath } = address
  const params = { worktree, relativePath }
  return callRuntimeRpc(host.target, 'files.stat', params, { timeoutMs: 15_000 }).then(
    () => true,
    () => false
  )
}

/** A folder Orca can list opens in the Files panel; any other local folder opens with the OS. */
export async function openDetectedFolder(args: FolderOpenArgs): Promise<void> {
  const { folderPath, worktreeId, worktreePath, hostWorkspaceFile, onFailure } = args
  if (args.openWithSystemDefault && args.systemOpenOwnerHostId !== null) {
    await openFolderWithSystem(folderPath, args.systemOpenOwnerHostId, onFailure)
    return
  }
  if (hostWorkspaceFile) {
    const { worktreeId, executionHostId, absolutePath } = hostWorkspaceFile
    if (isHostWorkspaceRoot(hostWorkspaceFile)) {
      revealHostWorkspaceRoot(hostWorkspaceFile)
    } else if (
      ownerWindowKeyOfWorkspace(worktreeId, executionHostId) !== currentWindowKey() &&
      !isCurrentTabWindowWorkspace(worktreeId, executionHostId)
    ) {
      const result = await window.api.ownership
        ?.select(workspaceRefForRenderer(worktreeId, executionHostId), {
          focus: true,
          revealFolderPath: absolutePath
        })
        .catch(() => null)
      if (!result?.ok) {
        onFailure({ verdict: 'unavailable' })
      }
    } else {
      revealFolderInWorktree(
        hostWorkspaceFile.worktreeId,
        hostWorkspaceFile.executionHostId,
        folderPath,
        onFailure
      )
    }
    return
  }
  // Why: the floating workspace has no Files panel.
  if (!isFloatingWorkspaceId(worktreeId)) {
    if (getRelativePathInsideRoot(folderPath, worktreePath) !== null) {
      revealFolderInWorktree(worktreeId, args.sourceHostId, folderPath, onFailure)
      return
    }
    const host = getTerminalFileContext(worktreeId, worktreePath, args.runtimeEnvironmentId)
    const before = useAppStore.getState()
    const listable = before.activeWorktreeId && (await isListableScratchFolder(host, folderPath))
    const now = useAppStore.getState()
    // Why: a newer click, workspace or sidebar choice made during the wait wins.
    if (
      !args.isCurrentRequest() ||
      now.activeWorktreeId !== before.activeWorktreeId ||
      now.activeWorkspaceExecutionHostId !== before.activeWorkspaceExecutionHostId ||
      now.rightSidebarRouteRequestId !== before.rightSidebarRouteRequestId
    ) {
      return
    }
    if (listable) {
      appStoreActions.showLinkedFolderInExplorer({
        worktreeId,
        worktreePath,
        // Pin the host that was asked; the link may have left it to the workspace's owner.
        runtimeEnvironmentId: host.target.kind === 'environment' ? host.target.environmentId : null,
        folderPath,
        linkedRoot: folderPath
      })
      return
    }
  }
  if (args.systemOpenOwnerHostId === LOCAL_EXECUTION_HOST_ID) {
    await openFolderWithSystem(folderPath, args.systemOpenOwnerHostId, onFailure)
    return
  }
  onFailure({ verdict: 'unavailable' })
}
