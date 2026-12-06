import { useCallback, useEffect, useRef, useState } from 'react'
import * as monaco from 'monaco-editor'
import { useTranslate } from '@/i18n/use-translate'
import {
  pickSourceLineForScrollTop,
  pickSyncBlockForLine,
  readMarkdownSyncBlocks
} from '../markdown-preview/split/markdown-split-scroll-sync'

const MIN_PANE_FRACTION = 0.2
// Why: programmatic scrolls echo back as scroll events on the other pane; ignore them briefly.
const ECHO_QUIET_MS = 120

/** Source on the left, live preview on the right, scrolling together. */
export function EditorMarkdownSplitSurface({
  monacoEditor,
  preview
}: {
  monacoEditor: React.JSX.Element
  preview: React.JSX.Element
}): React.JSX.Element {
  const t = useTranslate()
  const rowRef = useRef<HTMLDivElement | null>(null)
  const sourcePaneRef = useRef<HTMLDivElement | null>(null)
  const previewPaneRef = useRef<HTMLDivElement | null>(null)
  const [sourceFraction, setSourceFraction] = useState(0.5)
  const quietUntil = useRef({ editor: 0, preview: 0 })

  useEffect(() => {
    const sourcePane = sourcePaneRef.current
    const previewPane = previewPaneRef.current
    if (!sourcePane || !previewPane) {
      return
    }
    const disposables: monaco.IDisposable[] = []
    let scrollListener: monaco.IDisposable | null = null
    let boundEditor: monaco.editor.IStandaloneCodeEditor | null = null
    let scroller: HTMLElement | null = null
    let detachScroller: (() => void) | null = null

    const previewScroller = (): HTMLElement | null =>
      previewPane.querySelector<HTMLElement>('.markdown-preview')

    const syncPreviewToEditor = (editor: monaco.editor.IStandaloneCodeEditor): void => {
      const target = previewScroller()
      const line = editor.getVisibleRanges()[0]?.startLineNumber
      if (!target || line === undefined) {
        return
      }
      const block = pickSyncBlockForLine(readMarkdownSyncBlocks(target), line)
      quietUntil.current.preview = performance.now() + ECHO_QUIET_MS
      target.scrollTop = block?.top ?? 0
    }

    const syncEditorToPreview = (editor: monaco.editor.IStandaloneCodeEditor, el: HTMLElement) => {
      const line = pickSourceLineForScrollTop(readMarkdownSyncBlocks(el), el.scrollTop)
      if (line === null) {
        return
      }
      quietUntil.current.editor = performance.now() + ECHO_QUIET_MS
      editor.setScrollTop(editor.getTopForLineNumber(line))
    }

    const bindScroller = (editor: monaco.editor.IStandaloneCodeEditor): void => {
      const el = previewScroller()
      if (!el || el === scroller) {
        return
      }
      detachScroller?.()
      scroller = el
      const onScroll = (): void => {
        if (performance.now() < quietUntil.current.preview) {
          return
        }
        syncEditorToPreview(editor, el)
      }
      el.addEventListener('scroll', onScroll, { passive: true })
      detachScroller = () => el.removeEventListener('scroll', onScroll)
    }

    const bindEditor = (editor: monaco.editor.IStandaloneCodeEditor): void => {
      if (boundEditor === editor || !sourcePane.contains(editor.getContainerDomNode())) {
        return
      }
      // A remounted editor replaces the previous one.
      scrollListener?.dispose()
      boundEditor = editor
      scrollListener = editor.onDidScrollChange((event) => {
        if (!event.scrollTopChanged || performance.now() < quietUntil.current.editor) {
          return
        }
        bindScroller(editor)
        syncPreviewToEditor(editor)
      })
    }

    for (const editor of monaco.editor.getEditors()) {
      bindEditor(editor)
    }
    disposables.push(monaco.editor.onDidCreateEditor(bindEditor))
    // The preview mounts lazily, so look for its scroller whenever the pane's subtree changes.
    const observer = new MutationObserver(() => {
      if (boundEditor) {
        bindScroller(boundEditor)
      }
    })
    observer.observe(previewPane, { childList: true, subtree: true })

    return () => {
      observer.disconnect()
      detachScroller?.()
      scrollListener?.dispose()
      for (const disposable of disposables) {
        disposable.dispose()
      }
    }
  }, [])

  const startResize = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const row = rowRef.current
    if (!row) {
      return
    }
    event.preventDefault()
    const handle = event.currentTarget
    handle.setPointerCapture(event.pointerId)
    const onMove = (move: PointerEvent): void => {
      const rect = row.getBoundingClientRect()
      if (rect.width <= 0) {
        return
      }
      const next = (move.clientX - rect.left) / rect.width
      setSourceFraction(Math.min(1 - MIN_PANE_FRACTION, Math.max(MIN_PANE_FRACTION, next)))
    }
    const onUp = (): void => {
      handle.removeEventListener('pointermove', onMove)
      handle.removeEventListener('pointerup', onUp)
      handle.removeEventListener('pointercancel', onUp)
    }
    handle.addEventListener('pointermove', onMove)
    handle.addEventListener('pointerup', onUp)
    handle.addEventListener('pointercancel', onUp)
  }, [])

  return (
    <div ref={rowRef} className="flex h-full min-h-0 w-full">
      <div
        ref={sourcePaneRef}
        className="h-full min-h-0 min-w-0"
        style={{ width: `${sourceFraction * 100}%` }}
      >
        {monacoEditor}
      </div>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={t('editor.markdownSplit.resize', 'Resize source and preview panes')}
        className="w-1 shrink-0 cursor-col-resize bg-border/60 hover:bg-border"
        onPointerDown={startResize}
      />
      <div ref={previewPaneRef} className="h-full min-h-0 min-w-0 flex-1">
        {preview}
      </div>
    </div>
  )
}
