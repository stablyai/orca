import type { RuntimeFileOpenResult } from '../../shared/file-access/runtime-editor-file-open'

export type FileOpenMode = 'edit' | 'diff'
export type OpenChangedMode = FileOpenMode | 'both'

export type FileOpenRecord = {
  path: string
  mode: FileOpenMode
  staged?: boolean
  opened: boolean
  kind?: RuntimeFileOpenResult['kind']
  skipped?: boolean
  reason?: string
}

export type FileOpenChangedResult = {
  worktree: string
  mode: OpenChangedMode
  opened: FileOpenRecord[]
  skipped: FileOpenRecord[]
  totalChanged: number
}

export function formatOpenChangedResult(result: FileOpenChangedResult): string {
  if (result.totalChanged === 0) {
    return 'No changed files.'
  }
  const opened = result.opened.length
  const lines = [`Opened ${opened} changed file ${opened === 1 ? 'target' : 'targets'}.`]
  const skipped = result.skipped.length
  if (skipped > 0) {
    lines.push(`Skipped ${skipped} changed file ${skipped === 1 ? 'target' : 'targets'}:`)
    for (const record of result.skipped) {
      lines.push(`- ${record.path}: ${record.reason ?? 'not opened'}`)
    }
  }
  return lines.join('\n')
}
