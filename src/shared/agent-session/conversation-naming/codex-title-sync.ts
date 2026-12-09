export type CodexTitleBaseline = {
  source: string
  local: string
  external: string
}

export type CodexTitleRecordFields = {
  /** Last observed pair for this Codex thread, including a choice to keep different names. */
  codexTitleBaseline?: CodexTitleBaseline
  codexTitleRenameOrigin?: { source: string; name: string }
  codexTitleRevision?: number
}

export type CodexTitleConflict = { token: string; local: string; external: string }
export type CodexTitleChoice = { token: string; keep: 'local' | 'external' }
