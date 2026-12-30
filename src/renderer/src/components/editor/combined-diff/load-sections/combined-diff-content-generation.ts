import type { editor } from 'monaco-editor'
import { hasOpenDiffCommentDraft } from '@/components/diff-comments/diff-comment-view-zone-entry'
import { editorModelRegistry } from '@/lib/editor/monaco/editor-model-registry'
import { withoutByteOrderMark } from '#shared/text/byte-order-mark'
import { diffModelText } from '../../diff/monaco-view/diff-model-file-text'
import {
  diffSectionHasBom,
  isEditableDiffSection,
  type DiffSection
} from '../../diff/sections/diff-section-types'
import {
  attachedEditors,
  LONE_LINE_BREAK_RE,
  normalizeToModelEol
} from '../../model-lifetime/buffer-text/monaco-content-sync'
import type { ReloadedDiffSectionContent } from './combined-diff-section-load-state'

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
function canEditorTakeReload(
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
function unclaimedContentGeneration(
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

/** Panes share a model, so they must keep or leave it together. */
function isModelBeingTyped(openEditor: editor.ICodeEditor): boolean {
  const model = openEditor.getModel()
  return attachedEditors(openEditor).some(
    (attached) => attached.getModel() === model && attached.hasTextFocus()
  )
}

/** Changed content needs a fresh generation because model paths otherwise retain the old snapshot. */
export function reloadedContentGeneration(
  current: DiffSection | undefined,
  next: ReloadedDiffSectionContent,
  openEditor: editor.ICodeEditor | undefined,
  modelPathBase: (section: DiffSection, generation: number) => string
): number | undefined {
  if (!current) {
    return undefined
  }
  const generation = current.contentGeneration ?? 0
  // A new editor would drop the keyboard while someone types in this text.
  // An open note still needs one: the swap is what moves the note with its line.
  const keepsEditor = current.loading
    ? generation === 0
    : !!openEditor &&
      isModelBeingTyped(openEditor) &&
      !hasOpenDiffCommentDraft(openEditor) &&
      canEditorTakeReload(openEditor.getModel(), current, next)
  if (keepsEditor) {
    return current.contentGeneration
  }
  // Another pane may hold unsaved text under the next path; it must not show as this read's text.
  return unclaimedContentGeneration(
    current.loading ? generation : generation + 1,
    { ...current, ...next, bom: undefined },
    (candidate) => modelPathBase(current, candidate)
  )
}
