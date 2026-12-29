import type { editor, IPosition } from 'monaco-editor'
import { VimMode } from 'monaco-vim'

type VimPos = { line: number; ch: number }
type VimState = { lastMotion: unknown; lastHPos: number }
type MotionArgs = {
  down?: boolean
  forward?: boolean
  wrapped?: boolean
  firstNonBlank?: boolean
  linewise?: boolean
  repeat: number
}
type Motion = (
  this: { moveToEol: unknown; moveByLines: unknown },
  cm: {
    editor: editor.ICodeEditor
    getLine: (line: number) => string
    findPosV: (from: VimPos, amount: number, unit: 'line') => VimPos
  },
  head: VimPos,
  args: MotionArgs,
  vim: VimState,
  /** Absent when Ctrl-D and Ctrl-U call the motion directly. */
  inputState?: { operator?: string; operatorArgs?: { linewise?: boolean } | null }
) => VimPos | [anchor: VimPos, head: VimPos] | null

type VimApi = {
  defineMotion: (name: string, motion: Motion) => void
  mapCommand: (keys: string, type: 'motion', name: string, args: object) => void
}

/** The slice of Monaco's view model used here; each view line is one displayed line. */
type ViewModel = {
  coordinatesConverter: {
    convertModelPositionToViewPosition: (position: IPosition) => IPosition
    convertViewPositionToModelPosition: (position: IPosition) => IPosition
  }
  cursorConfig: {
    visibleColumnFromColumn: (viewModel: ViewModel, position: IPosition) => number
    columnFromVisibleColumn: (viewModel: ViewModel, line: number, visibleColumn: number) => number
  }
  getLineCount: () => number
  getLineMinColumn: (line: number) => number
  getLineMaxColumn: (line: number) => number
  getLineFirstNonWhitespaceColumn: (line: number) => number
}

function getViewModel(codeEditor: editor.ICodeEditor): ViewModel {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Monaco has no public API for wrapped lines; Vim only attaches to an editor with a model, so this is non-null.
  return (codeEditor as unknown as { _getViewModel: () => ViewModel })._getViewModel()
}

function isWrapped(codeEditor: editor.ICodeEditor): boolean {
  return codeEditor.getLayoutInfo().wrappingColumn !== -1
}

/** Clamps to the file, except that a wrapped operator whose count runs past the edge is cancelled. */
function findTargetLine(
  codeEditor: editor.ICodeEditor,
  viewModel: ViewModel,
  wanted: number,
  isOperator: boolean
): number | null {
  const target = Math.min(Math.max(wanted, 1), viewModel.getLineCount())
  return isOperator && target !== wanted && isWrapped(codeEditor) ? null : target
}

function toViewPosition(viewModel: ViewModel, { line, ch }: VimPos): IPosition {
  return viewModel.coordinatesConverter.convertModelPositionToViewPosition({
    lineNumber: line + 1,
    column: ch + 1
  })
}

function toVimPos(viewModel: ViewModel, lineNumber: number, column: number): VimPos {
  // A wrapped line's max column is already the start of the next displayed line.
  const lastCharColumn = Math.max(
    viewModel.getLineMinColumn(lineNumber),
    viewModel.getLineMaxColumn(lineNumber) - 1
  )
  const position = viewModel.coordinatesConverter.convertViewPositionToModelPosition({
    lineNumber,
    column: Math.min(column, lastCharColumn)
  })
  return VimMode.Pos(position.lineNumber - 1, position.column - 1)
}

// Where each editor's last gj/gk or 2g$ landed, and the display column it was aiming for.
const lastMoves = new WeakMap<VimState, { to: VimPos; goalColumn: number }>()

function findGoalColumn(
  motions: ThisParameterType<Motion>,
  codeEditor: editor.ICodeEditor,
  head: VimPos,
  vim: VimState,
  visibleColumn: number
): number {
  const lastMove = lastMoves.get(vim)
  if (
    (vim.lastMotion === moveByDisplayLines || vim.lastMotion === moveToWrappedLineEnd) &&
    lastMove?.to.line === head.line &&
    lastMove.to.ch === head.ch
  ) {
    return lastMove.goalColumn
  }
  const followsLineMove =
    vim.lastMotion === motions.moveToEol || vim.lastMotion === motions.moveByLines
  if (!followsLineMove || vim.lastHPos <= head.ch) {
    return visibleColumn
  }
  // j and k stopped short of their column, which counts from the start of the file line.
  const { wrappingColumn } = codeEditor.getLayoutInfo()
  return vim.lastHPos === Infinity || wrappingColumn <= 0
    ? vim.lastHPos
    : vim.lastHPos % wrappingColumn
}

/** Saves the aimed-for column for the next gj/gk here, and for j/k in the Vim state. */
function rememberGoal(viewModel: ViewModel, vim: VimState, to: VimPos, goalColumn: number): void {
  lastMoves.set(vim, { to, goalColumn })
  const { cursorConfig } = viewModel
  const position = toViewPosition(viewModel, to)
  const { lineNumber } = position
  const endColumn = cursorConfig.visibleColumnFromColumn(viewModel, {
    lineNumber,
    column: viewModel.getLineMaxColumn(lineNumber)
  })
  const shortfall =
    goalColumn < endColumn
      ? 0
      : goalColumn - cursorConfig.visibleColumnFromColumn(viewModel, position)
  vim.lastHPos = to.ch + shortfall
}

/** Vim's `:help exclusive` rule for an operator range that ends at the start of a line. */
function adjustOperatorRange(
  cm: Parameters<Motion>[0],
  head: VimPos,
  to: VimPos,
  args: MotionArgs,
  operator: string
): ReturnType<Motion> {
  const [start, end] = args.down ? [head, to] : [to, head]
  // monaco-vim's linewise change breaks the file's first line.
  if (operator === 'change' && start.line === 0) {
    args.linewise = false
  }
  if (args.linewise || end.ch > 0 || end.line === start.line) {
    return to
  }
  // Changing up to the line end equals a linewise change here.
  args.linewise = operator !== 'change' && !cm.getLine(start.line).slice(0, start.ch).trim()
  const newEnd = VimMode.Pos(end.line - 1, cm.getLine(end.line - 1).length)
  return args.down ? newEnd : [newEnd, to]
}

const moveByDisplayLines: Motion = function (cm, head, args, vim, inputState) {
  if (!args.wrapped) {
    // Ctrl-D and Ctrl-U keep moving by file lines, as the built-in motion does.
    const to = cm.findPosV(head, args.forward ? args.repeat : -args.repeat, 'line')
    vim.lastHPos = to.ch
    return to
  }
  const viewModel = getViewModel(cm.editor)
  const { cursorConfig } = viewModel
  const from = toViewPosition(viewModel, head)
  const visibleColumn = cursorConfig.visibleColumnFromColumn(viewModel, from)
  const goalColumn = findGoalColumn(this, cm.editor, head, vim, visibleColumn)
  // Dot-repeat reuses both args objects, so reset them. Vim's gj is linewise when wrap is off.
  args.linewise = !isWrapped(cm.editor)
  if (inputState?.operatorArgs) {
    inputState.operatorArgs.linewise = false
  }

  const wanted = from.lineNumber + (args.down ? args.repeat : -args.repeat)
  const target = findTargetLine(cm.editor, viewModel, wanted, !!inputState?.operator)
  if (target === null || target === from.lineNumber) {
    rememberGoal(viewModel, vim, head, goalColumn)
    return null
  }
  let column = cursorConfig.columnFromVisibleColumn(viewModel, target, goalColumn)
  // Monaco rounds to the nearest column; Vim stays on the tab that covers the goal.
  if (
    column > viewModel.getLineMinColumn(target) &&
    cursorConfig.visibleColumnFromColumn(viewModel, { lineNumber: target, column }) > goalColumn
  ) {
    column--
  }
  const landed = toVimPos(viewModel, target, column)
  // Monaco moves a cursor out of the middle of an emoji, so record where it will really be.
  const valid = cm.editor
    .getModel()
    ?.validatePosition({ lineNumber: landed.line + 1, column: landed.ch + 1 })
  const to: VimPos = valid ? VimMode.Pos(valid.lineNumber - 1, valid.column - 1) : landed
  rememberGoal(viewModel, vim, to, goalColumn)
  return inputState?.operator ? adjustOperatorRange(cm, head, to, args, inputState.operator) : to
}

const moveToWrappedLineStart: Motion = (cm, head, { firstNonBlank }) => {
  const viewModel = getViewModel(cm.editor)
  const { lineNumber } = toViewPosition(viewModel, head)
  const column = firstNonBlank
    ? viewModel.getLineFirstNonWhitespaceColumn(lineNumber) || Infinity
    : viewModel.getLineMinColumn(lineNumber)
  return toVimPos(viewModel, lineNumber, column)
}

const moveToWrappedLineEnd: Motion = (cm, head, { repeat }, vim, inputState) => {
  const viewModel = getViewModel(cm.editor)
  const wanted = toViewPosition(viewModel, head).lineNumber + repeat - 1
  const target = findTargetLine(cm.editor, viewModel, wanted, !!inputState?.operator)
  if (target === null) {
    return null
  }
  const to = toVimPos(viewModel, target, Infinity)
  // In Vim a counted g$ keeps later gj/gk at the row end; a plain g$ keeps the column it reached.
  if (repeat > 1 && isWrapped(cm.editor)) {
    rememberGoal(viewModel, vim, to, Infinity)
  } else {
    lastMoves.delete(vim)
  }
  return to
}

let defined = false

/** monaco-vim binds these keys but ignores soft wrap, so they act on whole file lines. */
export function defineVimDisplayLineMotions(codeEditor: editor.ICodeEditor): void {
  // The keymap is shared by every editor. Without Monaco's private view model, keep the built-in keys.
  if (defined || !('_getViewModel' in codeEditor)) {
    return
  }
  defined = true
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: monaco-vim always sets this static API; its published types omit it.
  const { Vim } = VimMode as unknown as { Vim: VimApi }
  // Keeps the built-in name because j and k check it to preserve the column.
  Vim.defineMotion('moveByDisplayLines', moveByDisplayLines)
  Vim.defineMotion('moveToWrappedLineStart', moveToWrappedLineStart)
  Vim.defineMotion('moveToWrappedLineEnd', moveToWrappedLineEnd)
  Vim.mapCommand('gj', 'motion', 'moveByDisplayLines', { down: true, wrapped: true })
  Vim.mapCommand('gk', 'motion', 'moveByDisplayLines', { down: false, wrapped: true })
  Vim.mapCommand('g0', 'motion', 'moveToWrappedLineStart', {})
  Vim.mapCommand('g^', 'motion', 'moveToWrappedLineStart', { firstNonBlank: true })
  Vim.mapCommand('g$', 'motion', 'moveToWrappedLineEnd', { inclusive: true })
}
