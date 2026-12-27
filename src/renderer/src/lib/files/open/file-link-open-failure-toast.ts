import type { FileOpenFailure } from '@/lib/files/open/terminal-file-open-failure'
import { isUncHostAccessCancelledError } from '../../../../../shared/file-access/local-file-access'
import {
  showFileLinkFolderUnavailableToast,
  showFileLinkNotFoundToast,
  showFileLinkUnverifiableToast
} from '@/lib/files/open/native-chat-file-link-toasts'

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
