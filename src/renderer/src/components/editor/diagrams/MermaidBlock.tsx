import React, {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
  useRef,
  useState
} from 'react'
import { Check, Copy, Maximize2 } from 'lucide-react'
import '@/assets/mermaid-diagrams.css'
import { useClipboardTextCopyFeedback } from '@/hooks/clipboard/use-clipboard-text-copy-feedback'
import { cn } from '@/lib/class-names'
import { toCodeClipboardText } from '@/lib/clipboard/clipboard-line-endings'
import {
  mermaidSvgHasAuthoredLabelColors,
  readableMermaidLabels,
  standaloneMermaidSvg
} from '../../../../../shared/document-preview/mermaid-diagram'
import {
  readMermaidDiagramSize,
  rememberMermaidDiagramSize,
  type MermaidDiagramSize
} from './mermaid-diagram-size-cache'
import { mermaidRenderer } from './mermaid-renderer'
import { bumpMermaidViewEpoch } from './mermaid-view-epoch'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'

/** A diagram with the page background it was themed against. */
export type RenderedMermaidDiagram = { svg: string; background?: string }

type MermaidBlockProps = {
  content: string
  className?: string
  pendingContent?: React.ReactNode
  renderEnabled?: boolean
  /** Shown under the block only while a diagram stands in for its source. */
  drawnSource?: React.ReactNode
  onRenderComplete?: () => void
  onExpand?: (diagram: RenderedMermaidDiagram) => void
}

function errorMessage(error: unknown): string {
  return error instanceof Error
    ? error.message
    : translate('auto.components.editor.MermaidBlock.invalidSyntax', 'Invalid mermaid syntax')
}

/** Render SVG with a source/error fallback so invalid syntax cannot break the preview. */
export default function MermaidBlock({
  content,
  className,
  pendingContent,
  renderEnabled = true,
  drawnSource,
  onRenderComplete,
  onExpand
}: MermaidBlockProps): React.JSX.Element {
  const t = useTranslate()
  // Pele IDs may only hold letters, digits, - and _.
  const idPrefix = `orca-mermaid-${useId().replace(/[^\w-]/g, '')}`
  const [loadError, setLoadError] = useState<string | null>(null)
  // While disabled (a streaming fence), skip type detection on every growing revision.
  const renderer = useSyncExternalStore(mermaidRenderer.subscribe, () =>
    renderEnabled ? mermaidRenderer.read(content) : null
  )

  useEffect(() => {
    if (!renderEnabled || renderer) {
      return
    }
    let cancelled = false
    mermaidRenderer
      .load(content)
      .catch((error: unknown) => !cancelled && setLoadError(errorMessage(error)))
    return () => {
      cancelled = true
    }
  }, [content, renderEnabled, renderer])

  const result = useMemo((): RenderedMermaidDiagram | { error: string } | null => {
    if (!renderer) {
      return renderEnabled && loadError ? { error: loadError } : null
    }
    try {
      const drawn = renderer(content, idPrefix)
      rememberMermaidDiagramSize(content, drawn)
      return { svg: drawn.svg }
    } catch (error) {
      return { error: errorMessage(error) }
    }
  }, [content, idPrefix, loadError, renderEnabled, renderer])

  useLayoutEffect(() => {
    if (result) {
      onRenderComplete?.()
    }
  }, [result, onRenderComplete])

  const reservedSize = renderEnabled && result === null ? readMermaidDiagramSize(content) : null
  const showsPendingContent =
    !reservedSize && (!renderEnabled || result === null) && pendingContent !== undefined
  const view = reservedSize
    ? 'placeholder'
    : showsPendingContent || result === null
      ? 'source'
      : 'error' in result
        ? 'error'
        : 'diagram'
  useLayoutEffect(() => {
    bumpMermaidViewEpoch()
    return bumpMermaidViewEpoch
  }, [view])

  if (showsPendingContent) {
    return <>{pendingContent}</>
  }

  const diagram = reservedSize ? (
    <MermaidSizePlaceholder size={reservedSize} />
  ) : result && 'error' in result ? (
    <div className="mermaid-block">
      <div className="mermaid-error">
        {t('auto.components.editor.MermaidBlock.dcc132e691', 'Diagram error:')} {result.error}
      </div>
      <pre>
        <code>{content}</code>
      </pre>
    </div>
  ) : result ? (
    <RenderedDiagram content={content} diagram={result} onExpand={onExpand} />
  ) : (
    <DrawnDiagram />
  )
  return (
    <>
      {className ? <div className={className}>{diagram}</div> : diagram}
      {view === 'diagram' || view === 'placeholder' ? drawnSource : null}
    </>
  )
}

// Mirrors pele's root SVG attributes so each surface's `.mermaid-block svg` rules size it like the real diagram.
function MermaidSizePlaceholder({ size }: { size: MermaidDiagramSize }): React.JSX.Element {
  return (
    <div className="mermaid-block" aria-hidden="true">
      <svg
        viewBox={`0 0 ${size.width} ${size.height}`}
        width={size.width}
        height={size.height}
        // No wider than the drawing, which shrink-wraps where a surface stretches diagrams.
        style={{ maxWidth: `min(100%, ${size.width}px)` }}
      />
    </div>
  )
}

function DrawnDiagram({ svg }: { svg?: string }): React.JSX.Element {
  const blockRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const drawn = blockRef.current?.querySelector('svg')
    if (!drawn || !svg || !mermaidSvgHasAuthoredLabelColors(svg)) {
      return
    }
    readableMermaidLabels(drawn)
    // Re-check when the theme repaints the root; only diagrams with authored label colours watch, and
    // only a palette change (not a zoom write to the same style attribute) rescans their labels.
    const palette = (): string => {
      const style = getComputedStyle(drawn)
      return `${style.getPropertyValue('--pele-surface')}|${style.getPropertyValue('--pele-bg')}`
    }
    let painted = palette()
    const themeChange = new MutationObserver(() => {
      const next = palette()
      if (next !== painted) {
        painted = next
        readableMermaidLabels(drawn)
      }
    })
    themeChange.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'style', 'data-code-editor-theme']
    })
    return () => themeChange.disconnect()
  }, [svg])
  return (
    <div
      ref={blockRef}
      className="mermaid-block"
      dangerouslySetInnerHTML={svg ? { __html: svg } : undefined}
    />
  )
}

const DIAGRAM_ACTION_BUTTON_CLASS =
  'flex size-6 items-center justify-center rounded-md bg-background/80 transition-opacity hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none'
const IDLE_DIAGRAM_ACTION_BUTTON_CLASS =
  'text-muted-foreground hover:text-accent-foreground can-hover:opacity-0 can-hover:group-hover/diagram:opacity-100 can-hover:focus-visible:opacity-100'

async function writeMermaidSource(source: string): Promise<boolean> {
  await window.api.ui.writeClipboardText(toCodeClipboardText(source))
  return true
}

function CopyDiagramSourceButton({ content }: { content: string }): React.JSX.Element | null {
  const t = useTranslate()
  const { canCopy, copyText, status } = useClipboardTextCopyFeedback(content, {
    writeText: writeMermaidSource
  })
  if (!canCopy) {
    return null
  }
  const copied = status === 'copied'
  const label = copied
    ? t('auto.components.editor.CheckRunCopyButton.copied', 'Copied')
    : t('auto.components.editor.MermaidBlock.copySource', 'Copy source')
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={(event) => {
        event.stopPropagation()
        void copyText()
      }}
      className={cn(
        DIAGRAM_ACTION_BUTTON_CLASS,
        copied ? 'text-status-success opacity-100' : IDLE_DIAGRAM_ACTION_BUTTON_CLASS
      )}
    >
      {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
    </button>
  )
}

function RenderedDiagram({
  content,
  diagram,
  onExpand
}: {
  content: string
  diagram: RenderedMermaidDiagram
  onExpand?: (diagram: RenderedMermaidDiagram) => void
}): React.JSX.Element {
  const t = useTranslate()
  const containerRef = useRef<HTMLDivElement>(null)
  const expandButtonRef = useRef<HTMLButtonElement>(null)
  const expandLabel = t('auto.components.editor.MermaidBlock.expand', 'Expand diagram')
  const expand = (): void => {
    if (!onExpand) {
      return
    }
    const drawn = containerRef.current?.querySelector<SVGSVGElement>('.mermaid-block > svg')
    if (drawn) {
      onExpand(standaloneMermaidSvg(drawn))
    }
  }
  return (
    <div
      ref={containerRef}
      className={cn('group/diagram relative', onExpand && 'cursor-zoom-in')}
      onClick={
        onExpand
          ? () => {
              // Why: dragging across labels selects text; only a plain click expands.
              if (window.getSelection()?.isCollapsed === false) {
                return
              }
              // Why: closing the viewer returns focus to whatever was focused when it opened.
              expandButtonRef.current?.focus({ preventScroll: true })
              expand()
            }
          : undefined
      }
    >
      <DrawnDiagram svg={diagram.svg} />
      <div data-orca-export-hide="true" className="absolute top-0 right-0 flex items-center gap-1">
        <CopyDiagramSourceButton content={content} />
        {onExpand ? (
          <button
            ref={expandButtonRef}
            type="button"
            aria-label={expandLabel}
            title={expandLabel}
            onClick={(event) => {
              event.stopPropagation()
              expand()
            }}
            className={cn(DIAGRAM_ACTION_BUTTON_CLASS, IDLE_DIAGRAM_ACTION_BUTTON_CLASS)}
          >
            <Maximize2 className="size-3.5" />
          </button>
        ) : null}
      </div>
    </div>
  )
}
