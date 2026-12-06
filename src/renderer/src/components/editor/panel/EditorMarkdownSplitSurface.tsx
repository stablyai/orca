import { useCallback, useEffect, useRef, useState } from 'react'
import * as monaco from 'monaco-editor'
import { useTranslate } from '@/i18n/use-translate'
import {
  pickSourceLineForScrollTop,
  pickSyncBlockForLine,
  readMarkdownSyncBlocks
} from '../markdown-preview/split/markdown-split-scroll-sync'

const MIN_PANE_FRACTION = 0.2
const KEYBOARD_RESIZE_STEP = 0.05
// Why: programmatic scrolls echo back as scroll events on the other pane; ignore them briefly.
const ECHO_QUIET_MS = 120

function clampSourceFraction(fraction: number): number {
  return Math.min(1 - MIN_PANE_FRACTION, Math.max(MIN_PANE_FRACTION, fraction))
}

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
    let boundEditor: monaco.editor.IStandaloneCodeEditor | null = null
    let scrollListener: monaco.IDisposable | null = null
    let createListener: monaco.IDisposable | null = null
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

    // Reads the editor bound right now, so a remounted Monaco keeps driving from the preview.
    const syncEditorToPreview = (el: HTMLElement): void => {
      const editor = boundEditor
      if (!editor) {
        return
      }
      const line = pickSourceLineForScrollTop(readMarkdownSyncBlocks(el), el.scrollTop)
      if (line === null) {
        return
      }
      quietUntil.current.editor = performance.now() + ECHO_QUIET_MS
      editor.setScrollTop(editor.getTopForLineNumber(line))
    }

    const bindScroller = (): void => {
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
        syncEditorToPreview(el)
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
        syncPreviewToEditor(editor)
      })
    }

    for (const editor of monaco.editor.getEditors()) {
      bindEditor(editor)
    }
    createListener = monaco.editor.onDidCreateEditor(bindEditor)
    // The preview mounts lazily and may remount, so attach its scroller as soon as it exists.
    bindScroller()
    const observer = new MutationObserver(bindScroller)
    observer.observe(previewPane, { childList: true, subtree: true })

    return () => {
      observer.disconnect()
      detachScroller?.()
      scrollListener?.dispose()
      createListener?.dispose()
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
      setSourceFraction(clampSourceFraction((move.clientX - rect.left) / rect.width))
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

  const resizeWithKeyboard = useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    const delta =
      event.key === 'ArrowLeft'
        ? -KEYBOARD_RESIZE_STEP
        : event.key === 'ArrowRight'
          ? KEYBOARD_RESIZE_STEP
          : 0
    if (delta === 0) {
      return
    }
    event.preventDefault()
    setSourceFraction((current) => clampSourceFraction(current + delta))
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
        aria-valuemin={Math.round(MIN_PANE_FRACTION * 100)}
        aria-valuemax={Math.round((1 - MIN_PANE_FRACTION) * 100)}
        aria-valuenow={Math.round(sourceFraction * 100)}
        tabIndex={0}
        className="w-1 shrink-0 cursor-col-resize bg-border/60 hover:bg-border focus-visible:bg-border focus-visible:outline-none"
        onPointerDown={startResize}
        onKeyDown={resizeWithKeyboard}
      />
      <div ref={previewPaneRef} className="h-full min-h-0 min-w-0 flex-1">
        {preview}
      </div>
    </div>
  )
}
