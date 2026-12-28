/** One tab's migration in an Orca-owned move; precomputed by the move coordinator. */
export type OpenFilePathRekey = {
  oldFileId: string
  newFileId: string
  oldFilePath: string
  newFilePath: string
  newRelativePath: string
  newLanguage?: string
  newMarkdownPreviewSourceFileId?: string
  /** Explicit rename of an untitled file consumes its untitled status. */
  consumeUntitled?: boolean
}

/** An open file's tabs in one workspace. */
export type EditorFilePlacement = { worktreeId: string; fileId: string }

export type RekeyOpenFilesResult = { ok: true } | { ok: false; reason: 'collision' | 'stale' }
