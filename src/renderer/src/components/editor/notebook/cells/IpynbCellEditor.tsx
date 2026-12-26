import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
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
import { getModelText } from '../../model-lifetime/buffer-text/monaco-model-file-text'
import {
  IPYNB_CODE_CELL_PREVIEW_MAX_LINES,
  getIpynbCodeCellPreviewLines
} from './ipynb-code-cell-lines'
import { installIpynbSelectionScroll } from './ipynb-selection-scroll'
import type { IpynbCell } from '@/lib/editor/notebook/ipynb-parse'
import type { IpynbEditingCell } from '../document/useIpynbEditingCell'
import { MarkdownPreviewBody } from '../../markdown-preview/render-tree/MarkdownPreviewBody'
import { IPYNB_MARKDOWN_CELL_COMPONENTS, IpynbCellAttachments } from './IpynbMarkdownImage'
import { useMonacoColorizedLines } from '../../monaco/MonacoCodeExcerpt'
import { useDocumentDarkTheme } from '@/hooks/theme/use-document-dark-theme'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useMonacoTheme } from '@/lib/editor/appearance/use-monaco-theme'

const NO_MARKDOWN_COMPONENTS: Components = {}
// Share preview/editor box metrics to avoid shifts on activation.
const CODE_LAYOUT = { lineHeight: 20, paddingY: 4, paddingX: 12 } as const
// Minimum-height rows keep colorized blank lines one line tall; preflight gives <code> its own font.
const CODE_ROW_STYLE = {
  paddingInline: CODE_LAYOUT.paddingX,
  fontFamily: 'inherit'
} as const
const VERTICAL_SCROLLBAR_SIZE = 14
// Monaco wraps at whole columns, short of its vertical scrollbar and 2px for the caret.
const WRAPPED_CODE_ROW_STYLE = {
  marginInlineStart: CODE_LAYOUT.paddingX,
  maxWidth: `round(round(down, 100% - ${CODE_LAYOUT.paddingX + VERTICAL_SCROLLBAR_SIZE + 2}px, 1ch), 1px)`,
  fontFamily: 'inherit'
} as const

export function IpynbMarkdownCell({
  source,
  components = NO_MARKDOWN_COMPONENTS
}: {
  source: string
  components?: Components
}): React.JSX.Element {
  const isDark = useDocumentDarkTheme()
  return (
    <div className={isDark ? 'markdown-dark' : 'markdown-light'}>
      <div className="markdown-body">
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
  editing: IpynbEditingCell | null
  editorRef: RefObject<editor.IStandaloneCodeEditor | null>
  onActivate: () => void
  onDeactivate: () => void
  onChange: (source: string) => void
}

type CellPress = { x: number; y: number; previewScrollsX: boolean; replayMousePress: boolean }

export function IpynbCellSource(props: IpynbCellSourceProps): React.JSX.Element {
  const { cell, source, editing, onActivate } = props
  const wrapsCode = useAppStoreKey('settings', (settings) => settings?.notebookWordWrap === true)
  const [press, setPress] = useState<CellPress | null>(null)
  const pressedByTouchRef = useRef(false)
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

  if (cell.kind === 'markdown' && (!editing || !cell.editable)) {
    return (
      <div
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
      {editing ? (
        <IpynbSourceEditor
          {...props}
          press={press}
          wordWrap={wrapsCode || cell.kind !== 'code' ? 'on' : 'off'}
        />
      ) : (
        <div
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
          <IpynbCodePreview source={source} language={cell.language} wraps={wrapsCode} />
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
  language,
  wraps
}: {
  source: string
  language: string
  wraps: boolean
}): React.JSX.Element {
  const typography = useEditorTypography()
  const lineHeight = typography.lineHeight || CODE_LAYOUT.lineHeight
  const lines = useMemo(() => getIpynbCodeCellPreviewLines(source), [source])
  const htmlLines = useMonacoColorizedLines(lines, language)
  // Monaco paints spaces as no-break spaces, which CSS never wraps at.
  const previewLines = useMemo(
    () => (wraps ? htmlLines.map((html) => html.replaceAll('\u00a0', ' ')) : htmlLines),
    [htmlLines, wraps]
  )
  return (
    <div
      className={cn(
        'text-foreground',
        wraps ? 'overflow-hidden' : 'overflow-x-auto',
        EDITOR_TYPOGRAPHY_SURFACE_CLASS
      )}
      style={{
        ...editorTypographyTextStyle(typography),
        lineHeight: `${lineHeight}px`,
        paddingBlock: CODE_LAYOUT.paddingY,
        maxHeight: wraps ? IPYNB_CODE_CELL_PREVIEW_MAX_LINES * lineHeight : undefined,
        // Monaco renders code without the app's body tracking.
        letterSpacing: 0
      }}
    >
      {lines.map((line, index) => (
        <code
          key={index}
          className={cn('block', wraps ? 'whitespace-pre-wrap wrap-anywhere' : 'whitespace-pre')}
          style={{ ...(wraps ? WRAPPED_CODE_ROW_STYLE : CODE_ROW_STYLE), minHeight: lineHeight }}
          dangerouslySetInnerHTML={{ __html: previewLines[index] || escapeHtml(line) }}
        />
      ))}
    </div>
  )
}

function IpynbSourceEditor({
  modelKey,
  cell,
  source,
  editing,
  editorRef,
  press,
  wordWrap,
  onDeactivate,
  onChange
}: IpynbCellSourceProps & {
  press: CellPress | null
  wordWrap: 'on' | 'off'
}): React.JSX.Element {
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
  const callbacksRef = useRef({ onChange, onDeactivate })
  const syncingSourceRef = useRef(false)
  const fitHeightRef = useRef<(() => void) | null>(null)
  // The mount-once fit closure must cap height with the live line height, which typography can change.
  const lineHeightRef = useRef(typographyOptions.lineHeight)

  useLayoutEffect(() => {
    callbacksRef.current = { onChange, onDeactivate }
  }, [onChange, onDeactivate])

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
    const editorInstance = monaco.editor.create(container, {
      dropIntoEditor: { enabled: false },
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
      scrollbar: {
        alwaysConsumeMouseWheel: false,
        verticalScrollbarSize: VERTICAL_SCROLLBAR_SIZE
      },
      wordWrap,
      // Break lines where the browser does in the preview, so a cell keeps its shape on activation.
      ...(cell.kind !== 'markdown' && { wrappingStrategy: 'advanced', wrappingIndent: 'none' })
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
    if (!editing?.viewState || autoFocusOwnerRef.current) {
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
    editorInstance.addCommand(
      monaco.KeyCode.Escape,
      () => callbacksRef.current.onDeactivate(),
      '!suggestWidgetVisible && !findWidgetVisible && !parameterHintsVisible'
    )
    const cleanupFindShortcut = installMonacoEditorFindShortcut(editorInstance)
    return () => {
      window.removeEventListener('focus', deactivateUnlessFocusReturned)
      cleanupFindShortcut()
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
      wordWrap
    })
    syncingSourceRef.current = true
    try {
      syncContentUpdate(editorInstance, source)
    } finally {
      syncingSourceRef.current = false
    }
    fitHeightRef.current?.()
  }, [source, cell.language, cell.editable, wordWrap, typographyOptions, editorRef])

  return <div ref={containerRef} />
}
