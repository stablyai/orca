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
import { installDiffChangeNavigationShortcut } from '../commands/editor-shortcuts'
import {
  useDiffEditorRegistration,
  type CustomDiffNavigator
} from '../diff/review/diff-navigation-context'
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
  navigationOrder?: number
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
  registerChangeNavigation = false,
  navigationOrder
}: MarkdownDiffViewerProps): React.JSX.Element {
  const t = useTranslate()
  const isIntrinsicLayout = layout === 'intrinsic'
  const containerRef = useRef<HTMLDivElement>(null)
  const leftPaneRef = useRef<HTMLDivElement>(null)
  const rightPaneRef = useRef<HTMLDivElement>(null)
  const intrinsicRef = useRef<HTMLDivElement>(null)
  const [activeRowIdState, setActiveRowIdState] = useState<string | null>(null)
  const activeRowIdRef = useRef<string | null>(null)
  const { registerCustomDiffNavigator, unregisterCustomDiffNavigator, navigateFromDiffTarget } =
    useDiffEditorRegistration()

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
      leftPaneRef.current?.querySelector<HTMLElement>(`#${encoded}`) ??
      intrinsicRef.current?.querySelector<HTMLElement>(`#${encoded}`)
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

  const { suppressSyncForJump } = useSyncedDiffPaneScroll({
    leftRef: leftPaneRef,
    rightRef: rightPaneRef,
    enabled: !isIntrinsicLayout && diffDoc.ok
  })

  const changedRowIds = diffDoc.ok ? diffDoc.changedRowIds : EMPTY_CHANGED_ROW_IDS
  const changeCount = changedRowIds.length
  const activeRowId =
    activeRowIdState !== null && changedRowIds.includes(activeRowIdState) ? activeRowIdState : null

  useEffect(() => {
    if (!diffDoc.ok) {
      return
    }
    const selectIndex = (nextIndex: number): void => {
      const nextRowId = changedRowIds[nextIndex]
      activeRowIdRef.current = nextRowId
      setActiveRowIdState(nextRowId)
      if (isIntrinsicLayout) {
        scrollPaneToRow(intrinsicRef.current, nextRowId)
      } else {
        suppressSyncForJump()
        scrollPaneToRow(leftPaneRef.current, nextRowId)
        scrollPaneToRow(rightPaneRef.current, nextRowId)
      }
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
      selectIndex(next)
    }
    const stepDiff: NonNullable<CustomDiffNavigator['stepDiff']> = (direction, options) => {
      if (changedRowIds.length === 0) {
        return false
      }
      if (options?.fromBoundary) {
        selectIndex(direction === 'next' ? 0 : changedRowIds.length - 1)
        return true
      }
      const current = activeRowIdRef.current ? changedRowIds.indexOf(activeRowIdRef.current) : -1
      if (current < 0) {
        selectIndex(direction === 'next' ? 0 : changedRowIds.length - 1)
        return true
      }
      const next = current + (direction === 'next' ? 1 : -1)
      if (next < 0 || next >= changedRowIds.length) {
        return false
      }
      selectIndex(next)
      return true
    }
    const navigator: CustomDiffNavigator = {
      changeCount,
      goToNextDiff: () => jump(1),
      goToPreviousDiff: () => jump(-1),
      stepDiff,
      clearActiveDiff: () => {
        activeRowIdRef.current = null
        setActiveRowIdState(null)
      }
    }
    if (registerChangeNavigation) {
      registerCustomDiffNavigator(navigator, { order: navigationOrder })
    }
    const cleanupShortcut = containerRef.current
      ? installDiffChangeNavigationShortcut(containerRef.current, (direction) => {
          if (registerChangeNavigation && navigateFromDiffTarget(navigator, direction)) {
            return
          }
          jump(direction === 'next' ? 1 : -1)
        })
      : null
    return () => {
      cleanupShortcut?.()
      if (registerChangeNavigation) {
        unregisterCustomDiffNavigator(navigator)
      }
    }
  }, [
    changeCount,
    changedRowIds,
    diffDoc.ok,
    isIntrinsicLayout,
    navigateFromDiffTarget,
    navigationOrder,
    registerChangeNavigation,
    registerCustomDiffNavigator,
    suppressSyncForJump,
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
          ref={containerRef}
          tabIndex={-1}
          data-markdown-diff-viewer
          data-markdown-diff-layout={layout}
          className={cn(
            'markdown-diff-shell flex min-w-0 flex-col bg-editor-surface outline-none',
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
              containerRef={intrinsicRef}
              activeRowId={activeRowId}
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
