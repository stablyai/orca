let restoredActiveFileId: string | null = null

/** The editor in front after a launch or window reload: the user has not picked it. */
export function noteRestoredActiveEditor(fileId: string | null): void {
  restoredActiveFileId = fileId
}

/** True once; the same file picked later is the user's own act. */
export function takeRestoredActiveEditor(fileId: string): boolean {
  if (restoredActiveFileId !== fileId) {
    return false
  }
  restoredActiveFileId = null
  return true
}
