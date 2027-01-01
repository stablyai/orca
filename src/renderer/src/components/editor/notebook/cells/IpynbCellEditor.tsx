import { MONACO_BASE_OPTIONS } from '@/components/editor/monaco/monaco-base-options'
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { Components } from 'react-markdown'
import type { editor } from 'monaco-editor'
import { monaco } from '@/lib/editor/monaco/monaco-setup'
import {
  EDITOR_TYPOGRAPHY_SURFACE_CLASS,
  editorTypographyTextStyle,
  monacoTypographyOptions
} from '@/lib/editor/appearance/editor-typography'
import { useEditorTypography } from '@/lib/editor/appearance/use-editor-typography'
import { cn } from '@/lib/class-names'
import { useEditorAutoFocusOwnerRef } from '../../commands/editor-command-owner-context'
import { installMonacoEditorFindShortcut } from '../../commands/editor-shortcuts'
import { syncContentUpdate } from '../../model-lifetime/buffer-text/monaco-content-sync'
import { getModelText } from '@/lib/editor/monaco/monaco-model-file-text'
import {
  IPYNB_CODE_CELL_PREVIEW_MAX_LINES,
  getIpynbCodeCellPreviewLines
} from './ipynb-code-cell-lines'
import { installIpynbSelectionScroll } from './ipynb-selection-scroll'
import type { IpynbCell } from '@/lib/editor/notebook/ipynb-parse'
import type { IpynbEditingCell } from '../document/useIpynbEditingCell'
import type { IpynbMatch } from '../document/IpynbFind'
import { MarkdownPreviewBody } from '../../markdown-preview/render-tree/MarkdownPreviewBody'
import { MarkdownPreviewTable } from '../../markdown-preview/render-tree/MarkdownPreviewTable'
import { useMarkdownCodeCssHighlights } from '@/lib/markdown/markdown-code-css-highlights'
import { IPYNB_MARKDOWN_CELL_COMPONENTS, IpynbCellAttachments } from './IpynbMarkdownImage'
import { IpynbMarkdownLink } from './IpynbMarkdownLink'
import { useMonacoColorizedLines } from '../../monaco/MonacoCodeExcerpt'
import { useDocumentDarkTheme } from '@/hooks/theme/use-document-dark-theme'
import { useMonacoTheme } from '@/lib/editor/appearance/use-monaco-theme'

const OUTPUT_MARKDOWN_COMPONENTS: Components = {
  a: IpynbMarkdownLink,
  table: MarkdownPreviewTable
}
// Share preview/editor box metrics to avoid shifts on activation.
const CODE_LAYOUT = { lineHeight: 20, paddingY: 4, paddingX: 12 } as const
// Fixed rows keep colorized blank lines one line tall; preflight gives <code> its own font.
const CODE_ROW_STYLE = {
  paddingInline: CODE_LAYOUT.paddingX,
  fontFamily: 'inherit'
} as const

export function IpynbMarkdownCell({
  source,
  components = OUTPUT_MARKDOWN_COMPONENTS
}: {
  source: string
  components?: Components
}): React.JSX.Element {
  const isDark = useDocumentDarkTheme()
  const [bodyElement, setBodyElement] = useState<HTMLDivElement | null>(null)
  useMarkdownCodeCssHighlights(bodyElement, null, source)
  return (
    <div className={isDark ? 'markdown-dark' : 'markdown-light'}>
      <div ref={setBodyElement} className="markdown-body">
        <MarkdownPreviewBody content={source} components={components} />
      </div>
    </div>
  )
}

type IpynbCellSourceProps = {
  /** Null for cells without a stable id, whose position-based key can move to another cell. */
  modelKey: string | null
  cell: IpynbCell
  source: string
  match: IpynbMatch | null
  editing: IpynbEditingCell | null
  editorRef: RefObject<editor.IStandaloneCodeEditor | null>
  onActivate: () => void
  onDeactivate: () => void
  onChange: (source: string) => void
}

type CellPress = { x: number; y: number; previewScrollsX: boolean; replayMousePress: boolean }

export function IpynbCellSource(props: IpynbCellSourceProps): React.JSX.Element {
  const { cell, source, editing, match, onActivate, onDeactivate } = props
  const [press, setPress] = useState<CellPress | null>(null)
  const pressedByTouchRef = useRef(false)
  const leftByEscapeRef = useRef(false)
  const takeFocusAfterEscape = useCallback((preview: HTMLDivElement | null): void => {
    if (preview && leftByEscapeRef.current) {
      leftByEscapeRef.current = false
      preview.focus({ preventScroll: true })
    }
  }, [])
  const activate = (nextPress: CellPress | null): void => {
    setPress(nextPress)
    onActivate()
  }
  const activateOnKeyDown = (event: React.KeyboardEvent): void => {
    if ((event.key === 'Enter' || event.key === ' ') && event.target === event.currentTarget) {
      event.preventDefault()
      activate(null)
    }
  }

  if (cell.kind === 'markdown' && !match && !editing) {
    return (
      <div
        ref={takeFocusAfterEscape}
        role={cell.editable ? 'button' : undefined}
        // Protected cells stay focusable: Shift+Enter walks to the next [tabindex="0"].
        tabIndex={0}
        className={cn(
          'min-h-8 rounded-md px-3 py-1 outline-none focus-visible:ring-1 focus-visible:ring-ring',
          cell.editable && 'cursor-text'
        )}
        onDoubleClick={cell.editable ? () => activate(null) : undefined}
        onKeyDown={cell.editable ? activateOnKeyDown : undefined}
      >
        <IpynbCellAttachments attachments={cell.attachments}>
          <IpynbMarkdownCell source={source} components={IPYNB_MARKDOWN_CELL_COMPONENTS} />
        </IpynbCellAttachments>
      </div>
    )
  }

  return (
    <div className="ipynb-code-surface code-editor-colors overflow-hidden rounded-md border border-border bg-muted/60 focus-within:border-ring">
      {editing || match ? (
        <IpynbSourceEditor
          {...props}
          press={match ? null : press}
          onEscape={() => {
            leftByEscapeRef.current = true
            onDeactivate()
          }}
        />
      ) : (
        <div
          ref={takeFocusAfterEscape}
          role="button"
          tabIndex={0}
          className="cursor-text outline-none"
          // Activate on press before the previous cell collapses and moves the click target.
          onMouseDown={(event) => {
            if (event.button === 0) {
              event.preventDefault()
              const preview = event.currentTarget.firstElementChild
              activate({
                x: event.clientX,
                y: event.clientY,
                // Raw cells wrap in Monaco, so only code cells gain a horizontal scrollbar.
                previewScrollsX:
                  cell.kind === 'code' && !!preview && preview.scrollWidth > preview.clientWidth,
                replayMousePress: shouldReplayMousePress(event, pressedByTouchRef.current)
              })
            }
          }}
          onPointerDown={(event) => {
            pressedByTouchRef.current = event.pointerType === 'touch'
          }}
          onKeyDown={activateOnKeyDown}
        >
          <IpynbCodePreview source={source} language={cell.language} />
        </div>
      )}
    </div>
  )
}

// Presses on the preview's scrollbar or padding, modified presses and touch only place the caret.
function shouldReplayMousePress(event: React.MouseEvent, pressedByTouch: boolean): boolean {
  return (
    event.target instanceof Element &&
    event.target.closest('code') !== null &&
    event.buttons === 1 &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.metaKey &&
    !event.shiftKey &&
    !pressedByTouch
  )
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function IpynbCodePreview({
  source,
  language
}: {
  source: string
  language: string
}): React.JSX.Element {
  const typography = useEditorTypography()
  const lineHeight = typography.lineHeight || CODE_LAYOUT.lineHeight
  const lines = useMemo(() => getIpynbCodeCellPreviewLines(source), [source])
  const htmlLines = useMonacoColorizedLines(lines, language)
  return (
    <div
      className={cn('overflow-x-auto text-foreground', EDITOR_TYPOGRAPHY_SURFACE_CLASS)}
      style={{
        ...editorTypographyTextStyle(typography),
        lineHeight: `${lineHeight}px`,
        paddingBlock: CODE_LAYOUT.paddingY,
        // Monaco renders code without the app's body tracking.
        letterSpacing: 0
      }}
    >
      {lines.map((line, index) => (
        <code
          key={index}
          className="block whitespace-pre"
          style={{ ...CODE_ROW_STYLE, height: lineHeight }}
          dangerouslySetInnerHTML={{ __html: htmlLines[index] || escapeHtml(line) }}
        />
      ))}
    </div>
  )
}

function IpynbSourceEditor({
  modelKey,
  cell,
  source,
  match,
  editing,
  editorRef,
  press,
  onActivate,
  onDeactivate,
  onEscape,
  onChange
}: IpynbCellSourceProps & { press: CellPress | null; onEscape: () => void }): React.JSX.Element {
  const monacoTheme = useMonacoTheme()
  const typography = useEditorTypography()
  // Monaco gets the CSS stack so cells match their DOM previews.
  const typographyOptions = useMemo(
    () => ({
      ...monacoTypographyOptions(typography),
      fontFamily: typography.cssFontFamily,
      lineHeight: typography.lineHeight || CODE_LAYOUT.lineHeight
    }),
    [typography]
  )
  const containerRef = useRef<HTMLDivElement>(null)
  const autoFocusOwnerRef = useEditorAutoFocusOwnerRef()
  const callbacksRef = useRef({ onChange, onDeactivate, onEscape })
  const syncingSourceRef = useRef(false)
  const fitHeightRef = useRef<(() => void) | null>(null)
  // The mount-once fit closure must cap height with the live line height, which typography can change.
  const lineHeightRef = useRef(typographyOptions.lineHeight)

  useLayoutEffect(() => {
    callbacksRef.current = { onChange, onDeactivate, onEscape }
  }, [onChange, onDeactivate, onEscape])

  useLayoutEffect(() => {
    monaco.editor.setTheme(monacoTheme)
  }, [monacoTheme])

  // Create before paint to avoid placeholders and guessed caret geometry; retain the model and undo history across external reloads.
  useLayoutEffect(() => {
    const container = containerRef.current
    if (!container) {
      return
    }
    const { paddingX, paddingY } = CODE_LAYOUT
    // Monaco restores undo for disposed models with this scheme; no other Monaco feature special-cases it.
    const uri =
      modelKey === null
        ? null
        : monaco.Uri.from({ scheme: 'vscode-userdata', path: `/${modelKey}` })
    const model = monaco.editor.createModel(
      source,
      cell.language,
      uri && !monaco.editor.getModel(uri) ? uri : undefined
    )
    // Notebook sources use \n, but on Windows Monaco starts text without line breaks on CRLF.
    model.setEOL(monaco.editor.EndOfLineSequence.LF)
    const editorInstance = monaco.editor.create(container, {
      ...MONACO_BASE_OPTIONS,
      model,
      readOnly: !cell.editable,
      automaticLayout: true,
      // Match preview geometry; the decorations lane supplies the inset without a gutter.
      ...typographyOptions,
      padding: { top: paddingY, bottom: paddingY },
      lineNumbers: 'off',
      glyphMargin: false,
      folding: false,
      lineDecorationsWidth: paddingX,
      minimap: { enabled: false },
      overviewRulerLanes: 0,
      renderLineHighlight: 'none',
      guides: { indentation: false },
      // Do not highlight other word occurrences when clicking or selecting cell text.
      occurrencesHighlight: 'off',
      selectionHighlight: false,
      scrollBeyondLastLine: false,
      // Auto-sized cells must yield wheel scrolling to the notebook.
      scrollbar: { alwaysConsumeMouseWheel: false },
      wordWrap: cell.kind === 'code' ? 'off' : 'on'
    })
    installIpynbSelectionScroll(editorInstance, container)
    editorRef.current = editorInstance
    // Monaco can add the horizontal scrollbar after measuring lines late; reserve it so that height change cannot end a drag.
    let minHeight = press?.previewScrollsX
      ? editorInstance.getContentHeight() + editorInstance.getLayoutInfo().horizontalScrollbarHeight
      : 0
    const fitHeight = (): void => {
      const maxHeight = IPYNB_CODE_CELL_PREVIEW_MAX_LINES * lineHeightRef.current
      const height = Math.max(editorInstance.getContentHeight(), minHeight)
      container.style.height = `${Math.min(height, maxHeight)}px`
      editorInstance.layout()
    }
    fitHeightRef.current = fitHeight
    fitHeight()
    editorInstance.onDidContentSizeChange((event) => {
      if (event.contentHeightChanged) {
        minHeight = 0
      }
      fitHeight()
    })
    // Restoring view state marks visible lines stable and forces tokenization before the first paint.
    editorInstance.restoreViewState(editing?.viewState ?? editorInstance.saveViewState())
    const target = press && editorInstance.getTargetAtClientPoint(press.x, press.y)
    if (target?.position) {
      editorInstance.setPosition(target.position)
      // Focus scrolls the notebook to Monaco's hidden input, which stays on line 1 until the caret is rendered.
      editorInstance.render()
    }
    // Why: a cell resumed with its tab must not pull focus from another pane.
    if (!match && (!editing?.viewState || autoFocusOwnerRef.current)) {
      editorInstance.focus()
    }
    if (press?.replayMousePress) {
      // Monaco counts clicks and starts drags from mousedown, so replay the press once the editor has its final size.
      queueMicrotask(() => {
        if (editorRef.current !== editorInstance) {
          return
        }
        const pressTarget = document.elementFromPoint(press.x, press.y)
        if (pressTarget && container.contains(pressTarget)) {
          pressTarget.dispatchEvent(
            new MouseEvent('mousedown', {
              bubbles: true,
              cancelable: true,
              view: window,
              detail: 1,
              buttons: 1,
              clientX: press.x,
              clientY: press.y
            })
          )
        }
      })
    }
    model.onDidChangeContent(() => {
      if (!syncingSourceRef.current) {
        callbacksRef.current.onChange(getModelText(model))
      }
    })
    const focusIsInEditor = (): boolean => container.contains(document.activeElement)
    const deactivateUnlessFocusReturned = (): void => {
      if (!focusIsInEditor()) {
        callbacksRef.current.onDeactivate()
      }
    }
    // Why: leaving the app keeps the cell editing so the caret comes back; recheck when the window
    // refocuses because focus may have moved meanwhile, e.g. into a browser pane.
    editorInstance.onDidBlurEditorWidget(() => {
      if (focusIsInEditor()) {
        window.addEventListener('focus', deactivateUnlessFocusReturned, { once: true })
      } else {
        callbacksRef.current.onDeactivate()
      }
    })
    // Escape closes an open widget first; only a bare Escape leaves the cell.
    // editor.addCommand can't be removed and keeps the closed editor alive. These fire in every editor, so match this one.
    const leaveCellCommandId = `orca.leaveNotebookCell.${editorInstance.getId()}`
    const leaveCellCommand = monaco.editor.addCommand({
      id: leaveCellCommandId,
      run: () => callbacksRef.current.onEscape()
    })
    const leaveCellKeybinding = monaco.editor.addKeybindingRule({
      keybinding: monaco.KeyCode.Escape,
      command: leaveCellCommandId,
      when: `editorId == '${editorInstance.getId()}' && !suggestWidgetVisible && !findWidgetVisible && !parameterHintsVisible`
    })
    const cleanupFindShortcut = installMonacoEditorFindShortcut(editorInstance)
    return () => {
      window.removeEventListener('focus', deactivateUnlessFocusReturned)
      cleanupFindShortcut()
      leaveCellKeybinding.dispose()
      leaveCellCommand.dispose()
      editorInstance.dispose()
      model.dispose()
      editorRef.current = null
      fitHeightRef.current = null
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- mount-once; see the Why above.
  }, [])

  useLayoutEffect(() => {
    const editorInstance = editorRef.current
    const model = editorInstance?.getModel()
    if (!editorInstance || !model) {
      return
    }
    if (model.getLanguageId() !== cell.language) {
      monaco.editor.setModelLanguage(model, cell.language)
    }
    lineHeightRef.current = typographyOptions.lineHeight
    editorInstance.updateOptions({
      ...typographyOptions,
      readOnly: !cell.editable,
      wordWrap: cell.kind === 'code' ? 'off' : 'on'
    })
    syncingSourceRef.current = true
    try {
      syncContentUpdate(editorInstance, source)
    } finally {
      syncingSourceRef.current = false
    }
    fitHeightRef.current?.()
  }, [source, cell.language, cell.kind, cell.editable, typographyOptions, editorRef])

  useIpynbMatchReveal(editorRef, match)
  return <div ref={containerRef} onFocus={match ? onActivate : undefined} />
}

function useIpynbMatchReveal(
  editorRef: RefObject<editor.IStandaloneCodeEditor | null>,
  match: IpynbMatch | null
): void {
  useLayoutEffect(() => {
    const instance = editorRef.current
    const model = instance?.getModel()
    const pane = instance?.getContainerDomNode().closest<HTMLElement>('[data-ipynb-viewport]')
    if (!match || !instance || !model || !pane) {
      return
    }
    const start = model.getPositionAt(match.start)
    const end = model.getPositionAt(match.end)
    const range = monaco.Range.fromPositions(start, end)
    const lineLimit = instance.getOption(monaco.editor.EditorOption.stopRenderingLineAfter)
    if (lineLimit >= 0 && end.column > lineLimit) {
      instance.updateOptions({ stopRenderingLineAfter: end.column })
    }
    const highlight = instance.createDecorationsCollection([
      { range, options: { inlineClassName: 'monaco-search-result-highlight' } }
    ])
    instance.setPosition(end)
    // A tall cell scrolls twice: inside Monaco past its line cap, then inside the notebook.
    instance.revealRangeInCenter(range, monaco.editor.ScrollType.Immediate)
    instance.render()
    const position = instance.getScrolledVisiblePosition(start)
    if (position) {
      const top = instance.getContainerDomNode().getBoundingClientRect().top + position.top
      const paneTop = pane.getBoundingClientRect().top
      const visibleTop = paneTop + (pane.querySelector('[data-ipynb-header]')?.clientHeight ?? 0)
      const bottom = paneTop + pane.clientHeight
      if (top < visibleTop || top + position.height > bottom) {
        pane.scrollTop += top - (visibleTop + bottom - position.height) / 2
      }
    }
    return () => highlight.clear()
  }, [match, editorRef])
}
