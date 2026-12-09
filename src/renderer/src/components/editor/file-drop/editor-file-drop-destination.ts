export type EditorFileDropDestination = {
  worktreeId: string
  /** When omitted, the store chooses this workspace's default editor destination. */
  groupId?: string
}

/** Opens some dropped paths another way (e.g. as pages); returns the paths left for the editor. */
export type EditorFileDropPreview = (
  paths: readonly string[],
  openSource: (paths: readonly string[]) => void
) => readonly string[]
