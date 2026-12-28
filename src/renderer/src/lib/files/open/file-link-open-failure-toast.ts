import type { FileOpenFailure } from '@/lib/files/open/terminal-file-open-failure'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { useAppStore } from '@/store/index'
import { isPathInsideOrEqual } from '#shared/file-access/cross-platform-path'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import { wslBridgeOfflineRefusal } from '#shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import type { WslMovedProject } from '#shared/wsl-move/wsl-moved-project'
import { isUncHostAccessCancelledError } from '../../../../../shared/file-access/local-file-access'
import {
  showFileLinkFolderUnavailableToast,
  showFileLinkMovedProjectToast,
  showFileLinkNotFoundToast,
  showFileLinkUnverifiableToast
} from '@/lib/files/open/native-chat-file-link-toasts'
import { isRevealOrEditorOpenBlocked } from '@/lib/files/os-open/local-path-open-guard'
import { getRevealInFileManagerLabel } from '@/lib/files/os-open/reveal-in-file-manager'
import { beginLinkOpenRequest } from '@/lib/links/link-open-request'

/** The project whose old folder on this computer holds `filePath`; its WSL host owns the files now. */
function movedProjectHolding(filePath: string): WslMovedProject | null {
  const file = parseWslUncPath(filePath)
  return (
    useAppStore.getState().wslMovedProjects.find((project) => {
      const root = parseWslUncPath(project.path)
      return (
        file !== null &&
        root !== null &&
        file.distro.toLowerCase() === root.distro.toLowerCase() &&
        isPathInsideOrEqual(root.linuxPath, file.linuxPath)
      )
    }) ?? null
  )
}

export function showFileLinkOpenFailureToast(filePath: string, failure: FileOpenFailure): void {
  if (isUncHostAccessCancelledError(failure.error)) {
    return
  }
  if (failure.verdict === 'unavailable') {
    showFileLinkFolderUnavailableToast(filePath)
  } else if (failure.verdict === 'unverifiable') {
    const moved = wslBridgeOfflineRefusal(failure.error) ? movedProjectHolding(filePath) : null
    if (moved) {
      showFileLinkMovedProjectToast(filePath, moved)
    } else {
      showFileLinkUnverifiableToast(filePath, failure.error)
    }
  } else {
    showFileLinkNotFoundToast(filePath)
  }
}

export function showOutsideDirectoryFolderToast(
  targetPath: string,
  revealOwner: ExecutionHostId,
  onReveal: (isCurrentRequest: () => boolean) => void | Promise<void>
): boolean {
  if (isRevealOrEditorOpenBlocked(revealOwner)) {
    return false
  }
  showFileLinkFolderUnavailableToast(targetPath, {
    action: {
      label: getRevealInFileManagerLabel(),
      onClick: () => {
        void onReveal(beginLinkOpenRequest())
      }
    }
  })
  return true
}
