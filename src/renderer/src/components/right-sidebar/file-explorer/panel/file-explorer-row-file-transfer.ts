import { getSelectedFolderTwinHostId } from '@/lib/workspace/ownership/folder-workspace-runtime-owner'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { resolveRemoteFileUrlTarget } from '@/components/editor/monaco/remote-file-url-target'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { getRuntimeGitRemoteFileUrl } from '@/runtime/source-control/git/runtime-git-working-tree-client'
import { useAppStore } from '@/store/index'
import { captureFileExplorerOperationGuard } from '../navigation/file-explorer-operation-owner'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { downloadRuntimeFile } from '@/runtime/files/reads/runtime-file-read-client'
import { showDownloadedFileToast } from '@/lib/files/download/downloaded-file-toast'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import type { TreeNode } from '../tree/file-explorer-types'
import {
  shouldShowCopyFileAction,
  shouldShowCopyRemoteUrlAction
} from './file-explorer-row-action-visibility'

export async function downloadRemoteFile(
  node: TreeNode,
  connectionIdOrRuntimeContext: string | RuntimeFileOperationArgs
): Promise<void> {
  try {
    const result =
      typeof connectionIdOrRuntimeContext === 'string'
        ? await window.api.fs.downloadFile({
            filePath: node.path,
            connectionId: connectionIdOrRuntimeContext
          })
        : await downloadRuntimeFile(connectionIdOrRuntimeContext, node.path, node.name)
    if (result.canceled) {
      return
    }
    showDownloadedFileToast(result.destinationPath)
  } catch (error) {
    toast.error(
      extractIpcErrorMessage(
        error,
        translate(
          'auto.components.right.sidebar.FileExplorerRow.b3e288bf41',
          "Failed to download '{{value0}}'.",
          { value0: node.name }
        )
      )
    )
  }
}

export async function copyFileToOsClipboard(
  node: TreeNode,
  connectionId?: string | null
): Promise<void> {
  const failureMessage = translate(
    'auto.components.right.sidebar.FileExplorerRow.b234ab25b4',
    'Could not copy the file to the clipboard'
  )
  if (!shouldShowCopyFileAction(node, connectionId)) {
    toast.error(failureMessage)
    return
  }
  const stagingFailureMessage = translate(
    'auto.components.right.sidebar.FileExplorerRow.clipboardStagingUnavailable',
    "Could not copy the file because Orca's temporary storage is unavailable"
  )
  try {
    const result = await window.api.ui.writeClipboardFile(
      connectionId ? { filePath: node.path, connectionId } : node.path
    )
    if (!result.ok) {
      toast.error(result.reason === 'staging-unavailable' ? stagingFailureMessage : failureMessage)
    }
  } catch (error) {
    toast.error(extractIpcErrorMessage(error, failureMessage))
  }
}

let latestRemoteUrlCopy = 0

export async function copyRemoteFileUrl(node: TreeNode, worktreeId: string): Promise<void> {
  if (!shouldShowCopyRemoteUrlAction(node, 1)) {
    return
  }
  const request = ++latestRemoteUrlCopy
  try {
    const guard = captureFileExplorerOperationGuard(worktreeId, node.operationOwner)
    const file = {
      worktreeId,
      filePath: node.path,
      relativePath: node.relativePath,
      runtimeEnvironmentId: runtimeTargetEnvironmentId(guard.route.target)
    }
    const resolveTarget = () => {
      const state = useAppStore.getState()
      return state.activeWorktreeId === worktreeId
        ? resolveRemoteFileUrlTarget(
            state,
            file,
            node.relativePath,
            getSelectedFolderTwinHostId(state, worktreeId)
          )
        : null
    }
    const resolved = resolveTarget()
    if (!resolved || (resolved.git.target.kind === 'local' && resolved.git.connectionId)) {
      return
    }

    const isCurrent = () => {
      if (request !== latestRemoteUrlCopy) {
        return false
      }
      try {
        guard.assertCurrent()
        // A folder can keep the same host while a different child repo takes over the path.
        const current = resolveTarget()
        if (
          !current ||
          current.git.worktreeId !== resolved.git.worktreeId ||
          current.git.worktreePath !== resolved.git.worktreePath ||
          current.git.connectionId !== resolved.git.connectionId ||
          current.relativePath !== resolved.relativePath
        ) {
          return false
        }
        return true
      } catch {
        return false
      }
    }
    try {
      const ticket = await window.api.ui.beginClipboardCopy?.()
      if (ticket === undefined || !isCurrent()) {
        return
      }
      // The editor RPC requires a line. All supported hosts put it in the fragment.
      const url = await getRuntimeGitRemoteFileUrl(resolved.git, {
        relativePath: resolved.relativePath,
        line: 1
      })
      if (!isCurrent()) {
        return
      }
      if (!url) {
        throw new Error('Missing remote URL')
      }
      const link = new URL(url)
      if (link.protocol !== 'https:' || link.username || link.password) {
        throw new Error('Invalid remote URL')
      }
      link.hash = ''
      await window.api.ui.writeClipboardText(link.href, isCurrent, ticket)
    } catch {
      if (!isCurrent()) {
        return
      }
      toast.error(
        translate(
          'auto.components.editor.richMarkdownLinkClipboard.copyLinkFailed',
          'Failed to copy link'
        )
      )
    }
  } catch {
    // The Explorer owner changed before the request could start.
  }
}
