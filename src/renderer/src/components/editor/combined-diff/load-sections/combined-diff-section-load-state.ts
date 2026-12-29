import type {
  DiffLineCounts,
  LargeDiffRenderLimit
} from '../../../../../../shared/source-control/diff/large-diff-render-limit'
import type { editor } from 'monaco-editor'
import { editorModelRegistry } from '@/lib/editor/monaco/editor-model-registry'
import { withoutByteOrderMark } from '#shared/text/byte-order-mark'
import {
  LONE_LINE_BREAK_RE,
  normalizeToModelEol
} from '../../model-lifetime/buffer-text/monaco-content-sync'
import { diffModelText } from '../../diff/monaco-view/diff-model-file-text'
import {
  diffSectionHasBom,
  isEditableDiffSection,
  type DiffSection
} from '../../diff/sections/diff-section-types'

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

function modelShowsText(model: editor.ITextModel, text: string): boolean {
  const shown = model.getValue()
  return normalizeToModelEol(text, model, shown) === shown
}

function modelShowsSection(model: editor.ITextModel, section: DiffSection): boolean {
  return modelShowsText(model, diffModelText(section.modifiedContent, diffSectionHasBom(section)))
}

/** Whether a reload changed only the text of an editable file, which its open editor can take. */
export function canEditorTakeReload(
  model: editor.ITextModel | null,
  section: DiffSection,
  next: ReloadedDiffSectionContent
): boolean {
  return (
    !!model &&
    showsText(section) &&
    showsText(next) &&
    section.originalContent === next.originalContent &&
    isEditableDiffSection(section) &&
    isEditableDiffSection({ area: section.area, diffResult: next.diffResult }) &&
    // Monaco holds one line ending, so @monaco-editor/react would rewrite mixed text and move the caret.
    !(
      next.modifiedContent.includes('\r') && next.modifiedContent.search(LONE_LINE_BREAK_RE) !== -1
    ) &&
    // Panes share this model: other text in it is another pane's draft, which a write would drop.
    (modelShowsSection(model, section) ||
      // The other pane may have taken this reload first.
      modelShowsSection(model, { ...section, ...next, bom: undefined }))
  )
}

/** The first generation whose models, if another pane has them open, already show this section. */
export function unclaimedContentGeneration(
  generation: number,
  section: DiffSection,
  modelPathBase: (generation: number) => string
): number {
  const registry = editorModelRegistry.get()
  if (!registry) {
    return generation
  }
  const originalText = withoutByteOrderMark(section.originalContent)
  for (let next = generation; ; next += 1) {
    const path = modelPathBase(next)
    const original = registry.editor.getModel(registry.Uri.parse(`${path}:original`))
    const modified = registry.editor.getModel(registry.Uri.parse(`${path}:modified`))
    if (
      (!original || modelShowsText(original, originalText)) &&
      (!modified || modelShowsSection(modified, section))
    ) {
      return next
    }
  }
}
