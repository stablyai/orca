import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { MarkdownDocument } from '../../../../../shared/file-listing/file-document'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { motionSafeScrollBehavior } from '@/hooks/theme/usePrefersReducedMotion'
import { getMarkdownDocumentIndex } from '../markdown/documents/markdown-doc-links'
import { MarkdownPreviewAnnotationContext } from '../markdown-preview/review/markdown-preview-annotation-context'
import type { MarkdownPreviewAnnotationRenderers } from '../markdown-preview/review/use-markdown-preview-annotation-renderers'
import { MarkdownPreviewImageContext } from '../markdown-preview/render-tree/MarkdownPreviewImage'
import { useMarkdownPreviewComponents } from '../markdown-preview/render-tree/use-markdown-preview-components'
import { useMarkdownPreviewSourceFoundation } from '../markdown-preview/surface/use-markdown-preview-source-foundation'
import { useDiffEditorRegistration } from '../diff/review/diff-navigation-context'
import { MarkdownDiffIntrinsicBody, MarkdownDiffSplitBody } from './MarkdownDiffBodies'
import { MarkdownDiffFallbackNotice } from './markdown-diff-blocks'
import { buildMarkdownDiffDocument } from './markdown-diff-model'
import { useSyncedDiffPaneScroll } from './markdown-diff-scroll-sync'

const EMPTY_MARKDOWN_DOCUMENTS: MarkdownDocument[] = []
const EMPTY_CHANGED_ROW_IDS: string[] = []

const PASS_THROUGH_ANNOTATION_RENDERERS: MarkdownPreviewAnnotationRenderers = {
  activeAnnotationBlockKey: null,
  renderAnnotationControls: () => null,
  wrapAnnotatedBlock: (_tag, _node, rendered) => rendered,
  getMarkdownCommentsForRange: () => [],
  handleAnnotatedMarkdownBlockClick: () => {}
}

export type MarkdownDiffViewerProps = {
  originalContent: string
  modifiedContent: string
  filePath: string
  sourceFileId?: string | null
  sourceWorktreeId?: string | null
  sourceRuntimeEnvironmentId?: string | null
  markdownDocuments?: MarkdownDocument[]
  onOpenDocument?: (
    document: MarkdownDocument,
    options?: { anchor?: string | null }
  ) => void | Promise<void>
  layout?: 'fill' | 'intrinsic'
  onSwitchToSource?: () => void
  registerChangeNavigation?: boolean
}

function scrollPaneToRow(pane: HTMLDivElement | null, rowId: string): void {
  if (!pane) {
    return
  }
  const target = pane.querySelector<HTMLElement>(`[data-diff-row-id="${CSS.escape(rowId)}"]`)
  if (!target) {
    return
  }
  target.scrollIntoView({ behavior: motionSafeScrollBehavior('smooth'), block: 'center' })
}

export default function MarkdownDiffViewer({
  originalContent,
  modifiedContent,
  filePath,
  sourceFileId = null,
  sourceWorktreeId = null,
  sourceRuntimeEnvironmentId = undefined,
  markdownDocuments = EMPTY_MARKDOWN_DOCUMENTS,
  onOpenDocument,
  layout = 'fill',
  onSwitchToSource,
  registerChangeNavigation = false
}: MarkdownDiffViewerProps): React.JSX.Element {
  const t = useTranslate()
  const isIntrinsicLayout = layout === 'intrinsic'
  const leftPaneRef = useRef<HTMLDivElement>(null)
  const rightPaneRef = useRef<HTMLDivElement>(null)
  const [activeRowIdState, setActiveRowIdState] = useState<string | null>(null)
  const activeRowIdRef = useRef<string | null>(null)
  const { registerCustomDiffNavigator, unregisterCustomDiffNavigator } = useDiffEditorRegistration()

  const sourceFoundation = useMarkdownPreviewSourceFoundation({
    content: modifiedContent,
    filePath,
    sourceFileId,
    sourceWorktreeId,
    sourceRuntimeEnvironmentId,
    prewarmImages: true
  })

  const markdownDocumentIndex = useMemo(
    () => getMarkdownDocumentIndex(markdownDocuments),
    [markdownDocuments]
  )

  const scrollToAnchor = useCallback((anchor: string): boolean => {
    const encoded = CSS.escape(anchor)
    const target =
      rightPaneRef.current?.querySelector<HTMLElement>(`#${encoded}`) ??
      leftPaneRef.current?.querySelector<HTMLElement>(`#${encoded}`)
    if (!target) {
      return false
    }
    target.scrollIntoView({ behavior: motionSafeScrollBehavior('smooth'), block: 'start' })
    return true
  }, [])

  const componentsFoundation = useMemo(
    () => ({ ...sourceFoundation, markdownDocumentIndex }),
    [sourceFoundation, markdownDocumentIndex]
  )

  const { components, previewImageContext } = useMarkdownPreviewComponents({
    foundation: componentsFoundation,
    viewport: { scrollToAnchor },
    filePath,
    onOpenDocument
  })

  const diffDoc = useMemo(
    () => buildMarkdownDiffDocument(originalContent, modifiedContent),
    [originalContent, modifiedContent]
  )

  useSyncedDiffPaneScroll({
    leftRef: leftPaneRef,
    rightRef: rightPaneRef,
    enabled: !isIntrinsicLayout && diffDoc.ok
  })

  const changedRowIds = diffDoc.ok ? diffDoc.changedRowIds : EMPTY_CHANGED_ROW_IDS
  const changeCount = changedRowIds.length
  const activeRowId =
    activeRowIdState !== null && changedRowIds.includes(activeRowIdState) ? activeRowIdState : null

  useEffect(() => {
    if (!registerChangeNavigation || !diffDoc.ok) {
      return
    }
    const jump = (delta: 1 | -1): void => {
      if (changedRowIds.length === 0) {
        return
      }
      const current = activeRowIdRef.current ? changedRowIds.indexOf(activeRowIdRef.current) : -1
      const next =
        current < 0
          ? delta > 0
            ? 0
            : changedRowIds.length - 1
          : (current + delta + changedRowIds.length) % changedRowIds.length
      const nextRowId = changedRowIds[next]
      activeRowIdRef.current = nextRowId
      setActiveRowIdState(nextRowId)
      scrollPaneToRow(leftPaneRef.current, nextRowId)
      scrollPaneToRow(rightPaneRef.current, nextRowId)
    }
    const navigator = {
      changeCount,
      goToNextDiff: () => jump(1),
      goToPreviousDiff: () => jump(-1)
    }
    registerCustomDiffNavigator(navigator)
    return () => unregisterCustomDiffNavigator(navigator)
  }, [
    changeCount,
    changedRowIds,
    diffDoc.ok,
    registerChangeNavigation,
    registerCustomDiffNavigator,
    unregisterCustomDiffNavigator
  ])

  if (!diffDoc.ok) {
    return (
      <MarkdownDiffFallbackNotice reason={diffDoc.reason} onSwitchToSource={onSwitchToSource} />
    )
  }

  const isDark =
    sourceFoundation.isDark ||
    (typeof document !== 'undefined' && document.documentElement.classList.contains('dark'))
  const themeClass = isDark ? 'markdown-dark' : 'markdown-light'
  const fontSizeStyle = { fontSize: `${sourceFoundation.editorFontSize}px` }
  const summaryPill =
    diffDoc.addedCount + diffDoc.removedCount + diffDoc.modifiedCount === 0 ? (
      <span className="text-2xs text-muted-foreground">
        {t('editor.markdownDiff.noRenderedChanges', 'No visible content changes')}
      </span>
    ) : (
      <span className="flex items-center gap-2 text-2xs tabular-nums">
        {diffDoc.addedCount > 0 && (
          <span className="markdown-diff-stat-added">+{diffDoc.addedCount}</span>
        )}
        {diffDoc.modifiedCount > 0 && (
          <span className="text-muted-foreground">~{diffDoc.modifiedCount}</span>
        )}
        {diffDoc.removedCount > 0 && (
          <span className="markdown-diff-stat-removed">-{diffDoc.removedCount}</span>
        )}
      </span>
    )

  return (
    <MarkdownPreviewAnnotationContext value={PASS_THROUGH_ANNOTATION_RENDERERS}>
      <MarkdownPreviewImageContext value={previewImageContext}>
        <div
          data-markdown-diff-viewer
          data-markdown-diff-layout={layout}
          className={cn(
            'markdown-diff-shell flex min-w-0 flex-col bg-editor-surface',
            isIntrinsicLayout ? 'h-auto' : 'h-full min-h-0'
          )}
        >
          <div className="markdown-diff-pane-headers grid shrink-0 grid-cols-2 border-b border-border bg-muted/25 text-2xs font-medium text-muted-foreground">
            <div className="flex min-w-0 items-center justify-between border-r border-border px-3 py-1.5">
              <span>{t('auto.components.editor.ImageDiffViewer.57aac3979a', 'Original')}</span>
            </div>
            <div className="flex min-w-0 items-center justify-between px-3 py-1.5">
              <span>{t('auto.components.editor.ImageDiffViewer.a651be62b0', 'Modified')}</span>
              {summaryPill}
            </div>
          </div>

          {isIntrinsicLayout ? (
            <MarkdownDiffIntrinsicBody
              diffDoc={diffDoc}
              components={components}
              themeClass={themeClass}
              fontSizeStyle={fontSizeStyle}
            />
          ) : (
            <MarkdownDiffSplitBody
              diffDoc={diffDoc}
              components={components}
              themeClass={themeClass}
              fontSizeStyle={fontSizeStyle}
              leftPaneRef={leftPaneRef}
              rightPaneRef={rightPaneRef}
              activeRowId={activeRowId}
            />
          )}
        </div>
      </MarkdownPreviewImageContext>
    </MarkdownPreviewAnnotationContext>
  )
}
