export type HiddenOutputRestoreRequestMembers = {
  unregisterBacklogRecovery: (() => void) | null
  unregisterDocumentVisibilityRecovery: (() => void) | null
  requestHiddenOutputRestoreIfNeeded: (opts?: { bypassScheduler?: boolean }) => boolean
}
