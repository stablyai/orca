import { diffArrays } from 'diff'
import type { editor } from 'monaco-editor'
import type { EditorLineEnding } from '../../../../../../shared/editor/saving/editor-end-of-line'

const BOM = '\uFEFF'

/** The model's text as the file holds it: Monaco keeps a leading BOM beside the text, never in it. */
export function getModelText(model: editor.ITextModel): string {
  return model.getValue(undefined, true)
}

/** A BOM change is not an edit Monaco can apply, so it resets the model; true when it did. */
function resetModelOnBomChange(model: editor.ITextModel, text: string): boolean {
  if (text.startsWith(BOM) === getModelText(model).startsWith(BOM)) {
    return false
  }
  const eol = model.getEndOfLineSequence()
  model.setValue(text)
  model.setEOL(eol)
  return true
}

/** Replace the whole text, keeping the BOM flag beside the text rather than in it. */
export function replaceModelText(
  model: editor.ITextModel,
  text: string,
  applyEdit: (edit: editor.IIdentifiedSingleEditOperation) => void
): void {
  if (resetModelOnBomChange(model, text)) {
    return
  }
  applyEdit({
    range: model.getFullModelRange(),
    text: text.startsWith(BOM) ? text.slice(1) : text
  })
}

export type MonacoContentSyncMode = 'undoable' | 'read-only-live-tail'
/** Mount-only: a stale retained model's undo entries describe text that no longer exists. */
type MonacoMountSyncMode = MonacoContentSyncMode | 'reset-history'

/** A CR or LF that is not half of a CRLF pair; global, so `exec` callers set `lastIndex` first. */
export const LONE_LINE_BREAK_RE = /\r(?!\n)|(?<!\r)\n/g

/** `content` as a model with ending `eol` holds it: Monaco breaks lines at CR, LF and CRLF alike. */
export function toModelLineEnding(content: string, eol: EditorLineEnding): string {
  return content.replace(eol === '\r\n' ? LONE_LINE_BREAK_RE : /\r\n|\r|\n/g, eol)
}

export function normalizeToModelEol(
  content: string,
  model: editor.ITextModel,
  currentContent: string
): string {
  const eol = model.getEOL()
  // Compare normalized EOLs because Monaco cannot retain the filesystem’s raw line endings.
  if ((eol === '\n' && !content.includes('\r')) || content === currentContent) {
    return content
  }
  return toModelLineEnding(content, eol === '\r\n' ? '\r\n' : '\n')
}

/** A model without line breaks takes the ending of incoming text that has them, as a fresh load would. */
function adoptIncomingLineEnding(model: editor.ITextModel, content: string): void {
  const firstBreak = content.search(/\r\n|\n|\r/)
  if (firstBreak === -1 || model.getLineCount() > 1) {
    return
  }
  const eol = content.startsWith('\r\n', firstBreak) ? '\r\n' : '\n'
  if (model.getEOL() !== eol) {
    // Literal EndOfLineSequence values (LF = 0, CRLF = 1) keep this free of the Monaco runtime.
    model.setEOL(eol === '\r\n' ? 1 : 0)
  }
}

function applyModelEdits(
  editorInstance: editor.IStandaloneCodeEditor,
  model: editor.ITextModel,
  edits: editor.IIdentifiedSingleEditOperation[],
  mode: MonacoContentSyncMode,
  withUndoStops: boolean
): void {
  if (mode === 'read-only-live-tail') {
    // Machine-owned live tails need no undo; recording them retains another growing log copy.
    model.applyEdits(edits)
    return
  }
  if (withUndoStops) {
    editorInstance.pushUndoStop()
  }
  // Typing Enter leaves its auto-indent pending a trim that the next pushed edit would apply, so a
  // sync that leaves that line alone would no longer match the synced text. An empty non-undo
  // edit drops the pending trim without a content event, version bump or undo entry.
  model.applyEdits([])
  model.pushEditOperations([], edits, () => null)
  if (withUndoStops) {
    editorInstance.pushUndoStop()
  }
}

/** A run of old lines replaced by new ones; 0-based start, either side may be empty. */
type LinesHunk = { oldStart: number; oldCount: number; newLines: string[] }

/**
 * Most line edits a split may take, counted as jsdiff does (a replaced line is a remove plus an
 * add). Past it, or past the timeout on duplicate-heavy text, the block is edited whole.
 */
const MAX_DIFF_EDITS = 100
const DIFF_TIMEOUT_MS = 10

/**
 * Edit only the lines that changed, so unchanged lines keep their decorations and view zones even
 * between two far-apart edits, and a word-wrapped model does not recompute every line.
 */
function changedLinesEdits(
  model: editor.ITextModel,
  content: string
): editor.IIdentifiedSingleEditOperation[] {
  const eol = model.getEOL()
  const oldLines = model.getLinesContent()
  const newLines = content.split(eol)
  const commonLimit = Math.min(oldLines.length, newLines.length)
  let prefix = 0
  while (prefix < commonLimit && oldLines[prefix] === newLines[prefix]) {
    prefix++
  }
  let suffix = 0
  while (
    suffix < commonLimit - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix++
  }
  const block: LinesHunk = {
    oldStart: prefix,
    oldCount: oldLines.length - suffix - prefix,
    newLines: newLines.slice(prefix, newLines.length - suffix)
  }
  const hunks = blockHunks(oldLines, block) ?? [block]
  return hunks.flatMap((hunk) => hunkEdits(oldLines, eol, hunk))
}

/** Line-for-line edits need no diff: the runs of differing lines are the hunks. */
function sameLengthHunks(oldLines: string[], block: LinesHunk): LinesHunk[] | null {
  const hunks: LinesHunk[] = []
  let changed = 0
  let open: LinesHunk | null = null
  for (let i = 0; i < block.newLines.length; i++) {
    const line = block.newLines[i]
    if (oldLines[block.oldStart + i] === line) {
      open = null
      continue
    }
    changed += 2
    if (changed > MAX_DIFF_EDITS) {
      return null
    }
    if (!open) {
      open = { oldStart: block.oldStart + i, oldCount: 0, newLines: [] }
      hunks.push(open)
    }
    open.oldCount += 1
    open.newLines.push(line)
  }
  return hunks
}

/** Split the changed block at the unchanged lines inside it, or null to keep it whole. */
function blockHunks(oldLines: string[], block: LinesHunk): LinesHunk[] | null {
  if (block.oldCount < 2 && block.newLines.length < 2) {
    return null
  }
  if (block.oldCount === block.newLines.length) {
    return sameLengthHunks(oldLines, block)
  }
  const oldBlock = oldLines.slice(block.oldStart, block.oldStart + block.oldCount)
  const changes = diffArrays(oldBlock, block.newLines, {
    maxEditLength: MAX_DIFF_EDITS,
    timeout: DIFF_TIMEOUT_MS
  })
  if (!changes) {
    return null
  }
  const hunks: LinesHunk[] = []
  let oldIndex = block.oldStart
  let open: LinesHunk | null = null
  for (const change of changes) {
    if (!change.added && !change.removed) {
      open = null
      oldIndex += change.count
      continue
    }
    if (!open) {
      open = { oldStart: oldIndex, oldCount: 0, newLines: [] }
      hunks.push(open)
    }
    if (change.removed) {
      open.oldCount += change.count
      oldIndex += change.count
    } else {
      open.newLines.push(...change.value)
    }
  }
  return hunks
}

function lineRange(startLine: number, startColumn: number, endLine: number, endColumn: number) {
  return { startLineNumber: startLine, startColumn, endLineNumber: endLine, endColumn }
}

/**
 * Monaco reports a replacement as one changed event per rewritten line, and a wrapped model
 * re-sums row counts to the end of the file for each (quadratic). So a hunk becomes an in-place
 * rewrite of its first line plus a pure delete of the rest: one changed event, then only inserted
 * or deleted lines. The first line is rewritten in place so a view zone or mark on it stays put.
 */
function hunkEdits(
  oldLines: string[],
  eol: string,
  { oldStart, oldCount, newLines }: LinesHunk
): editor.IIdentifiedSingleEditOperation[] {
  const endOf = (line: number): number => oldLines[line - 1].length + 1
  const first = oldStart + 1
  const last = oldStart + oldCount
  if (oldCount === 0) {
    // Pure insertion: append after the kept line above, or before the kept line below.
    return oldStart > 0
      ? [
          {
            range: lineRange(oldStart, endOf(oldStart), oldStart, endOf(oldStart)),
            text: newLines.map((line) => eol + line).join('')
          }
        ]
      : [{ range: lineRange(1, 1, 1, 1), text: newLines.map((line) => line + eol).join('') }]
  }
  if (newLines.length === 0) {
    // Pure deletion, with the line break that separates the block from a kept line.
    return [
      {
        range:
          oldStart > 0
            ? lineRange(oldStart, endOf(oldStart), last, endOf(last))
            : lineRange(1, 1, last + 1, 1),
        text: ''
      }
    ]
  }
  const edits = [{ range: lineRange(first, 1, first, endOf(first)), text: newLines.join(eol) }]
  if (last > first) {
    edits.push({ range: lineRange(first, endOf(first), last, endOf(last)), text: '' })
  }
  return edits
}

function replaceModelContent(
  editorInstance: editor.IStandaloneCodeEditor,
  model: editor.ITextModel,
  currentContent: string,
  content: string,
  mode: MonacoMountSyncMode,
  withUndoStops: boolean
): void {
  if (currentContent === content) {
    return
  }
  if (mode === 'reset-history') {
    // setValue drops undo entries that describe replaced text, but re-detects the EOL from it.
    const eol = model.getEndOfLineSequence()
    model.setValue(content)
    model.setEOL(eol)
    return
  }
  const viewState = mode === 'undoable' ? editorInstance.saveViewState() : null
  if (!resetModelOnBomChange(model, content)) {
    const text = content.startsWith(BOM) ? content.slice(1) : content
    applyModelEdits(editorInstance, model, changedLinesEdits(model, text), mode, withUndoStops)
  }
  if (viewState) {
    editorInstance.restoreViewState(viewState)
  }
}

/** Reconcile retained models on remount: the React wrapper skips its initial value sync, hiding intervening external writes. */
export function syncContentOnMount(
  editorInstance: editor.IStandaloneCodeEditor,
  content: string,
  mode: MonacoMountSyncMode = 'undoable',
  currentContentSnapshot?: string
): boolean {
  const model = editorInstance.getModel()
  if (!model) {
    return false
  }
  const modelContent = currentContentSnapshot ?? getModelText(model)
  adoptIncomingLineEnding(model, content)
  const normalizedContent = normalizeToModelEol(content, model, modelContent)
  if (modelContent === normalizedContent) {
    return false
  }
  // Avoid an undo stop on mount that would let Undo restore pre-remount text.
  replaceModelContent(editorInstance, model, modelContent, normalizedContent, mode, false)
  return true
}

/** Sync mounted prop updates; callers filter their own emitted-content echoes first. */
export function syncContentUpdate(
  editorInstance: editor.IStandaloneCodeEditor,
  content: string,
  mode: MonacoContentSyncMode = 'undoable'
): void {
  const model = editorInstance.getModel()
  if (!model) {
    return
  }
  const currentContent = getModelText(model)
  adoptIncomingLineEnding(model, content)
  const normalizedContent = normalizeToModelEol(content, model, currentContent)
  if (currentContent.length === normalizedContent.length) {
    replaceModelContent(editorInstance, model, currentContent, normalizedContent, mode, true)
    return
  }
  if (
    normalizedContent.length > currentContent.length &&
    normalizedContent.startsWith(currentContent) &&
    currentContent.startsWith(BOM) === normalizedContent.startsWith(BOM)
  ) {
    // Append in place to preserve viewport, selection, find and tokenization state above the new text.
    const fullRange = model.getFullModelRange()
    applyModelEdits(
      editorInstance,
      model,
      [
        {
          range: lineRange(
            fullRange.endLineNumber,
            fullRange.endColumn,
            fullRange.endLineNumber,
            fullRange.endColumn
          ),
          text: normalizedContent.slice(currentContent.length)
        }
      ],
      mode,
      true
    )
    return
  }
  replaceModelContent(editorInstance, model, currentContent, normalizedContent, mode, true)
}
