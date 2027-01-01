import type { ConfirmationDialogContextValue } from '@/lib/confirmation/confirmation-dialog-context'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import {
  getFileExplorerOperationRoute,
  getFileExplorerOwnerUnresolvedMessage
} from '@/lib/files/explorer/file-explorer-operation-owner'
import { readWslMappedDriveShare } from '@/components/wsl-move/wsl-mapped-drive-share-store'
import { isWslUncPath } from '#shared/file-access/wsl-paths'
import type { TreeNode } from '@/lib/files/explorer/file-explorer-types'

export function needsRemoteDeleteConfirmation(node: TreeNode): boolean {
  const owner = node.operationOwner ?? { kind: 'unresolved' as const }
  return owner.kind !== 'local' && getFileExplorerOperationRoute(owner) !== null
}

export function isLocalDeleteNode(node: TreeNode): boolean {
  return (node.operationOwner ?? { kind: 'unresolved' as const }).kind === 'local'
}

/** A local delete inside a WSL distro, which has no Recycle Bin. */
export function isWslDeleteNode(node: TreeNode, isWindows: boolean): boolean {
  return (
    isWindows &&
    isLocalDeleteNode(node) &&
    isWslUncPath(readWslMappedDriveShare(node.path) ?? node.path)
  )
}

export function getFileDeleteErrorMessage(error: unknown): string | undefined {
  const message = readIpcErrorDetail(error)
  return message === getFileExplorerOwnerUnresolvedMessage()
    ? translate(
        'auto.components.right.sidebar.useFileDeletion.8b8ee9d22f',
        "Couldn't determine which host owns this file. Check the workspace connection and try again."
      )
    : message
}

function permanentDeleteDescription(node: TreeNode, isWslDelete: boolean): string {
  if (isWslDelete) {
    return node.isDirectory
      ? translate(
          'fileExplorer.permanentDelete.directory',
          'This permanently deletes the directory and its contents. This cannot be undone.'
        )
      : translate(
          'fileExplorer.permanentDelete.file',
          'This permanently deletes the file. This cannot be undone.'
        )
  }
  return node.isDirectory
    ? translate(
        'auto.components.right.sidebar.useFileDeletion.7fb9435c86',
        'This permanently deletes the directory and its contents on the remote host. This cannot be undone.'
      )
    : translate(
        'auto.components.right.sidebar.useFileDeletion.23e98f192f',
        'This permanently deletes the file on the remote host. This cannot be undone.'
      )
}

export function permanentBatchDeleteDescription(hasWslDelete: boolean): string {
  return hasWslDelete
    ? translate(
        'fileExplorer.permanentDelete.items',
        'This permanently deletes the selected items and any directory contents. This cannot be undone.'
      )
    : translate(
        'auto.components.right.sidebar.useFileDeletion.dd029aa5cd',
        'This permanently deletes the selected items and any directory contents on the remote host. This cannot be undone.'
      )
}

// Remote and WSL deletes bypass Trash and may be unrecoverable.
export function confirmPermanentDelete(
  confirm: ConfirmationDialogContextValue,
  node: TreeNode,
  isWslDelete: boolean
): Promise<boolean> {
  return confirm({
    title: translate('common.delete', 'Delete'),
    description: [node.name, permanentDeleteDescription(node, isWslDelete)].join('\n'),
    confirmLabel: translate('auto.components.right.sidebar.useFileDeletion.92276aceb7', 'Delete'),
    confirmVariant: 'destructive'
  })
}

export function fileDeleteFailedMessage(
  name: string,
  isRemote: boolean,
  isWindows: boolean
): string {
  if (isRemote) {
    return translate(
      'auto.components.right.sidebar.useFileDeletion.deleteFailed',
      "Failed to delete '{{name}}'.",
      { name }
    )
  }
  return isWindows
    ? translate(
        'auto.components.right.sidebar.useFileDeletion.recycleBinFailed',
        "Failed to move '{{name}}' to the Recycle Bin.",
        { name }
      )
    : translate(
        'auto.components.right.sidebar.useFileDeletion.trashFailed',
        "Failed to move '{{name}}' to the Trash.",
        { name }
      )
}

export function mixedBatchDeleteDescription(isWindows: boolean): string {
  return isWindows
    ? translate(
        'auto.components.right.sidebar.useFileDeletion.mixedRecycleBin',
        'Remote items are permanently deleted and cannot be undone. Local items move to the Recycle Bin.'
      )
    : translate(
        'auto.components.right.sidebar.useFileDeletion.mixedTrash',
        'Remote items are permanently deleted and cannot be undone. Local items move to the Trash.'
      )
}
