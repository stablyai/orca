import type { DiffSectionBom } from './diff-section-bom-history'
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
  executableBitChange?: GitStatusEntry['executableBitChange']
  added?: number
  removed?: number
  originalContent: string
  modifiedContent: string
  bom?: DiffSectionBom
  collapsed: boolean
  loading: boolean
  loadOnDemand?: boolean
  error?: string
  dirty: boolean
  /** Git discards in this window when the text was last typed; a later one of this file stops its auto save. */
  typedAtGitDiscardCount?: number
  /** A save was refused because disk changed since this section loaded. */
  saveConflict?: true
  /** Kept across a Git change for its unsaved edit; reload once that edit is gone. */
  baselineStale?: true
  /** Taken over from a closed tab and not read since; a commit in between must not empty it. */
  unreadSinceReopen?: true
  diffResult: GitDiffResult | null
  encodingKey?: string
  operation?: ReturnType<typeof acquireEditorFileOperation>
  largeDiffRenderLimit: LargeDiffRenderLimit | null
  // Bump on refetch so path-owned retained Monaco models cannot replay old content.
  contentGeneration?: number
}

export function diffSectionHasBom(section: DiffSection): boolean {
  return section.bom?.present ?? hasByteOrderMark(diffSectionSavedContent(section))
}

export function diffSectionSavedContent(section: DiffSection): string {
  return section.diffResult?.kind === 'text'
    ? section.diffResult.modifiedContent
    : section.modifiedContent
}

/** Only unstaged non-symlink sections can be edited and saved back to their file. */
export function isEditableDiffSection(section: Pick<DiffSection, 'area' | 'diffResult'>): boolean {
  return (
    section.area === 'unstaged' &&
    !(section.diffResult?.kind === 'text' && section.diffResult.modifiedIsSymlink)
  )
}
