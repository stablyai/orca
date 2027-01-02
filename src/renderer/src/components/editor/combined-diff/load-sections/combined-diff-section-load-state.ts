import type { GitDiffTextResult } from '#shared/git/diff/git-diff-compare-types'
import {
  getLargeDiffRenderLimit,
  type DiffLineCounts,
  type LargeDiffRenderLimit
} from '#shared/source-control/diff/large-diff-render-limit'
import {
  getStoredTextDiffContent,
  getStoredTextDiffResult,
  isPrunedTextDiffResult
} from '../../diff/large-files/large-diff-section-content'
import type { SavedFileText } from '@/lib/editor/autosave/editor-autosave'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import type { DiffSection } from '../../diff/sections/diff-section-types'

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

/** A loaded diff or typed text, which goes away with its row. A failed read only holds an empty diff. */
export function holdsDiffReview(section: DiffSection | undefined): boolean {
  return Boolean(section?.diffResult && !section.error) || hasUnsavedEdit(section)
}

export function withWrittenDiffText(section: DiffSection, written: GitDiffTextResult): DiffSection {
  const largeDiffRenderLimit = getLargeDiffRenderLimit(written)
  return {
    ...section,
    ...getStoredTextDiffContent(written, largeDiffRenderLimit),
    diffResult: getStoredTextDiffResult(written, largeDiffRenderLimit),
    largeDiffRenderLimit
  }
}

/** The section after its file was saved in another view, or null when it has to be read again.
 *  A read would empty the review of a file committed since. */
export function withTextSavedElsewhere(
  section: DiffSection,
  saved: SavedFileText,
  isReading = false
): DiffSection | null {
  if (section.area !== 'unstaged' && section.area !== 'untracked') {
    return section
  }
  const { diffResult } = section
  const readFrom = section.operation?.context
  if (
    readFrom?.expectedExecutionHostId &&
    (readFrom.expectedExecutionHostId !== saved.context.expectedExecutionHostId ||
      runtimeTargetEnvironmentId(readFrom.target) !==
        runtimeTargetEnvironmentId(saved.context.target))
  ) {
    return section
  }
  if (
    // A read under way may predate the save.
    isReading ||
    !readFrom?.expectedExecutionHostId ||
    hasUnsavedEdit(section) ||
    section.error ||
    diffResult?.kind !== 'text' ||
    // A link's diff text is its target path, not the saved file.
    diffResult.modifiedIsSymlink ||
    isPrunedTextDiffResult(diffResult)
  ) {
    return null
  }
  if (
    diffResult.modifiedContent === saved.content &&
    diffResult.modifiedUtf8DiskSignature === undefined
  ) {
    return section
  }
  return {
    ...withWrittenDiffText(section, {
      ...diffResult,
      modifiedContent: saved.content,
      modifiedUtf8DiskSignature: undefined
    }),
    bom: undefined,
    contentGeneration: (section.contentGeneration ?? 0) + 1
  }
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
