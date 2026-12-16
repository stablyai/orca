import { hasByteOrderMark } from '../../../../../../shared/text/byte-order-mark'
import type { GitDiffResult } from '../../../../../../shared/git/diff/git-diff-compare-types'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import type { LargeDiffRenderLimit } from '../../../../../../shared/source-control/diff/large-diff-render-limit'
import type { acquireEditorFileOperation } from '@/lib/editor/file-operations/editor-file-operation-owner'

export type DiffSection = {
  key: string
  path: string
  status: string
  area?: GitStatusEntry['area']
  oldPath?: string
  added?: number
  removed?: number
  originalContent: string
  modifiedContent: string
  /** A saved leading U+FEFF typed into a plain model must stay editable through undo. */
  modelHasBom?: boolean
  /** Undo across a successful empty save should restore the old marker. Subsequent typing starts plain. */
  clearedBom?: { modelId: string; version: number; saved?: true }
  collapsed: boolean
  loading: boolean
  loadOnDemand?: boolean
  error?: string
  dirty: boolean
  /** A save was refused because disk changed since this section loaded. */
  saveConflict?: true
  /** Kept across a Git change for its unsaved edit; reload once that edit is gone. */
  baselineStale?: true
  diffResult: GitDiffResult | null
  encodingKey?: string
  operation?: ReturnType<typeof acquireEditorFileOperation>
  largeDiffRenderLimit: LargeDiffRenderLimit | null
  // Bump on refetch so path-owned retained Monaco models cannot replay old content.
  contentGeneration?: number
}

export function diffSectionHasBom(section: DiffSection): boolean {
  return section.modelHasBom ?? hasByteOrderMark(diffSectionSavedContent(section))
}

export function diffSectionSavedContent(section: DiffSection): string {
  return section.diffResult?.kind === 'text'
    ? section.diffResult.modifiedContent
    : section.modifiedContent
}

/** Only unstaged sections can be edited and saved back to their file. */
export function isEditableDiffSection(section: Pick<DiffSection, 'area'>): boolean {
  return section.area === 'unstaged'
}
