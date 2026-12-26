let automaticOpenDepth = 0

/** Orca picks the workspace itself (a restore, a deletion's successor): that never wakes its host. */
export function runAsAutomaticWorkspaceOpen<T>(open: () => T): T {
  automaticOpenDepth += 1
  try {
    return open()
  } finally {
    automaticOpenDepth -= 1
  }
}

export function isAutomaticWorkspaceOpen(): boolean {
  return automaticOpenDepth > 0
}
