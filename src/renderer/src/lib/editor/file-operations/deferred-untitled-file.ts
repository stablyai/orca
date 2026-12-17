import type { OpenFile } from '@/store/slices/editor/types/open-file'

// Explicit true marks a disposable draft. A successful read or first save gives it a disk baseline.
export function isDeferredUntitledFile(
  file:
    | Pick<OpenFile, 'isUntitled' | 'deleteUntouchedOnClose' | 'lastKnownDiskSignature'>
    | undefined
): boolean {
  return (
    file?.isUntitled === true &&
    file.deleteUntouchedOnClose === true &&
    file.lastKnownDiskSignature === undefined
  )
}
