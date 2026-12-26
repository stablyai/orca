import { hasNativeFileDragTypes } from '../../../../../shared/file-import/native-file-drop'
import { WORKSPACE_FILE_DRAG_SOURCE_MIME, WORKSPACE_FILE_PATHS_MIME } from './workspace-file-drag'

let disposeInstalledGuard: (() => void) | null = null
const claimedOsFileDragEvents = new WeakSet<DragEvent>()

export function markOsFileDragEventClaimed(event: DragEvent): void {
  claimedOsFileDragEvents.add(event)
}

export function hasOsFileDragTypes(
  types: Iterable<string> | ArrayLike<string> | null | undefined
): boolean {
  if (!hasNativeFileDragTypes(types)) {
    return false
  }
  const values = Array.from(types ?? [])
  return (
    !values.includes(WORKSPACE_FILE_PATHS_MIME) && !values.includes(WORKSPACE_FILE_DRAG_SOURCE_MIME)
  )
}

export function installOsFileDropCancellationGuard(): () => void {
  if (disposeInstalledGuard) {
    return disposeInstalledGuard
  }

  const onCapture = (event: DragEvent): void => {
    if (!hasOsFileDragTypes(event.dataTransfer?.types)) {
      return
    }
    if (event.defaultPrevented) {
      claimedOsFileDragEvents.add(event)
    }
    event.preventDefault()
  }
  const onUnclaimed = (event: DragEvent): void => {
    if (!hasOsFileDragTypes(event.dataTransfer?.types) || claimedOsFileDragEvents.has(event)) {
      return
    }
    event.preventDefault()
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'none'
    }
  }

  document.addEventListener('dragenter', onCapture, true)
  document.addEventListener('dragover', onCapture, true)
  document.addEventListener('drop', onCapture, true)
  document.addEventListener('dragenter', onUnclaimed)
  document.addEventListener('dragover', onUnclaimed)
  document.addEventListener('drop', onUnclaimed)

  const dispose = (): void => {
    document.removeEventListener('dragenter', onCapture, true)
    document.removeEventListener('dragover', onCapture, true)
    document.removeEventListener('drop', onCapture, true)
    document.removeEventListener('dragenter', onUnclaimed)
    document.removeEventListener('dragover', onUnclaimed)
    document.removeEventListener('drop', onUnclaimed)
    if (disposeInstalledGuard === dispose) {
      disposeInstalledGuard = null
    }
  }
  disposeInstalledGuard = dispose
  return dispose
}
