import type { FileOpenFailure } from '@/components/terminal-pane/links/files/terminal-file-open-failure'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { isUncHostAccessCancelledError } from '../../../../../shared/file-access/local-file-access'
import {
  showFileLinkFolderUnavailableToast,
  showFileLinkNotFoundToast,
  showFileLinkUnverifiableToast
} from '@/components/native-chat/links/actions/native-chat-file-link-toasts'
import { isRevealOrEditorOpenBlocked } from '@/lib/files/os-open/local-path-open-guard'
import {
  getRevealInFileManagerLabel,
  revealInFileManager
} from '@/lib/files/os-open/reveal-in-file-manager'
import { beginLinkOpenRequest } from '@/lib/links/link-open-request'

export function showFileLinkOpenFailureToast(filePath: string, failure: FileOpenFailure): void {
  if (isUncHostAccessCancelledError(failure.error)) {
    return
  }
  if (failure.verdict === 'unavailable') {
    showFileLinkFolderUnavailableToast(filePath)
  } else if (failure.verdict === 'unverifiable') {
    showFileLinkUnverifiableToast(filePath, failure.error)
  } else {
    showFileLinkNotFoundToast(filePath)
  }
}

export function showOutsideDirectoryFolderToast(
  targetPath: string,
  revealOwner: ExecutionHostId,
  isStopped: () => boolean
): boolean {
  if (isRevealOrEditorOpenBlocked(revealOwner)) {
    return false
  }
  showFileLinkFolderUnavailableToast(targetPath, {
    action: {
      label: getRevealInFileManagerLabel(),
      onClick: () => {
        beginLinkOpenRequest()
        if (!isStopped()) {
          void revealInFileManager(targetPath, revealOwner)
        }
      }
    }
  })
  return true
}
