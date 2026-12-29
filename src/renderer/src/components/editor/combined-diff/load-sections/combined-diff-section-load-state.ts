import type {
  DiffLineCounts,
  LargeDiffRenderLimit
} from '../../../../../../shared/source-control/diff/large-diff-render-limit'
import { LONE_LINE_BREAK_RE } from '../../model-lifetime/buffer-text/monaco-content-sync'
import { isEditableDiffSection, type DiffSection } from '../../diff/sections/diff-section-types'

// Null diff results already imply clean state: dirty can only come from a mounted, loaded editor.
export function shouldRequestCombinedDiffSectionLoad(
  section: Pick<DiffSection, 'diffResult' | 'error'> | undefined,
  isLoading: boolean
): boolean {
  return Boolean(section && section.diffResult === null && !section.error && !isLoading)
}

/** Typed text with no copy on disk, or a refused save the user has not settled; a reload would drop either. */
export function hasUnsavedEdit(section: DiffSection | undefined): boolean {
  return Boolean(section?.dirty || section?.saveConflict)
}

type ReloadedDiffSectionContent = Pick<
  DiffSection,
  'diffResult' | 'error' | 'largeDiffRenderLimit' | 'originalContent' | 'modifiedContent'
>

type LimitedDiffRenderLimit = Extract<LargeDiffRenderLimit, { limited: true }>

function isSameDiffLineCounts(
  current: DiffLineCounts | null,
  next: DiffLineCounts | null
): boolean {
  if (!current || !next) {
    return current === next
  }
  return current.original === next.original && current.modified === next.modified
}

function isSameLineCountMinimums(
  current: LimitedDiffRenderLimit,
  next: LimitedDiffRenderLimit
): boolean {
  return (
    (current.lineCountsAreMinimum?.original ?? false) ===
      (next.lineCountsAreMinimum?.original ?? false) &&
    (current.lineCountsAreMinimum?.modified ?? false) ===
      (next.lineCountsAreMinimum?.modified ?? false)
  )
}

/** Skip identical text refetches after watcher events to avoid unnecessary Monaco model swaps and row measurement. */
export function isUnchangedDiffSectionReload(
  current: ReloadedDiffSectionContent,
  next: ReloadedDiffSectionContent
): boolean {
  if (current.error !== next.error) {
    return false
  }
  // Only text diffs compare by content; binary/image results carry data this can't see.
  if (current.diffResult?.kind !== 'text' || next.diffResult?.kind !== 'text') {
    return false
  }
  if (current.diffResult.modifiedIsSymlink !== next.diffResult.modifiedIsSymlink) {
    return false
  }
  const currentLimit = current.largeDiffRenderLimit
  const nextLimit = next.largeDiffRenderLimit
  if ((currentLimit?.limited ?? false) !== (nextLimit?.limited ?? false)) {
    return false
  }
  // Limited sections prune text to empty strings; render-limit metadata is their only visible change signal.
  if (currentLimit?.limited === true && nextLimit?.limited === true) {
    return (
      currentLimit.reason === nextLimit.reason &&
      currentLimit.characterCount === nextLimit.characterCount &&
      currentLimit.limits.maxLinesPerSide === nextLimit.limits.maxLinesPerSide &&
      currentLimit.limits.maxCombinedCharacters === nextLimit.limits.maxCombinedCharacters &&
      isSameDiffLineCounts(currentLimit.lineCounts, nextLimit.lineCounts) &&
      isSameLineCountMinimums(currentLimit, nextLimit)
    )
  }
  return (
    current.originalContent === next.originalContent &&
    current.modifiedContent === next.modifiedContent &&
    current.diffResult.modifiedUtf8DiskSignature === next.diffResult.modifiedUtf8DiskSignature
  )
}

function showsText(section: ReloadedDiffSectionContent): boolean {
  return (
    section.diffResult?.kind === 'text' && !section.error && !section.largeDiffRenderLimit?.limited
  )
}

/** Whether a reload changed only the text of an editable file, which its open editor can take. */
export function isEditableTextReload(
  section: DiffSection,
  next: ReloadedDiffSectionContent
): boolean {
  return (
    showsText(section) &&
    showsText(next) &&
    section.originalContent === next.originalContent &&
    isEditableDiffSection(section) &&
    isEditableDiffSection({ area: section.area, diffResult: next.diffResult }) &&
    // Monaco holds one line ending, so @monaco-editor/react would rewrite mixed text and move the caret.
    !(next.modifiedContent.includes('\r') && next.modifiedContent.search(LONE_LINE_BREAK_RE) !== -1)
  )
}
