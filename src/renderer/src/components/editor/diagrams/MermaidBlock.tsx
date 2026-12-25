import React, {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
  useRef,
  useState
} from 'react'
import { Maximize2 } from 'lucide-react'
import '@/assets/mermaid-diagrams.css'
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
  /** Whether a diagram, or the space reserved for one, shows instead of the source or an error. */
  onDiagramShownChange?: (shown: boolean) => void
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
  onDiagramShownChange,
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
  const diagramShown = view === 'diagram' || view === 'placeholder'
  useLayoutEffect(() => {
    onDiagramShownChange?.(diagramShown)
  }, [diagramShown, onDiagramShownChange])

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
  ) : result && onExpand ? (
    <ExpandableDiagram diagram={result} onExpand={onExpand} />
  ) : (
    <DrawnDiagram svg={result?.svg} />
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

function ExpandableDiagram({
  diagram,
  onExpand
}: {
  diagram: RenderedMermaidDiagram
  onExpand: (diagram: RenderedMermaidDiagram) => void
}): React.JSX.Element {
  const t = useTranslate()
  const buttonRef = useRef<HTMLButtonElement>(null)
  const label = t('auto.components.editor.MermaidBlock.expand', 'Expand diagram')
  const expand = (): void => {
    const drawn =
      buttonRef.current?.parentElement?.querySelector<SVGSVGElement>('.mermaid-block > svg')
    if (drawn) {
      onExpand(standaloneMermaidSvg(drawn))
    }
  }
  return (
    <div
      className="group/diagram relative cursor-zoom-in"
      onClick={(event) => {
        // Why: dragging across labels selects text; only a plain click expands.
        const selection = window.getSelection()
        if (selection?.isCollapsed === false && selection.containsNode(event.currentTarget, true)) {
          return
        }
        // Why: closing the viewer returns focus to whatever was focused when it opened.
        buttonRef.current?.focus({ preventScroll: true })
        expand()
      }}
    >
      <DrawnDiagram svg={diagram.svg} />
      <button
        ref={buttonRef}
        type="button"
        data-orca-export-hide="true"
        aria-label={label}
        title={label}
        onClick={(event) => {
          event.stopPropagation()
          expand()
        }}
        className="absolute top-0 right-0 flex size-6 items-center justify-center rounded-md bg-background/80 text-muted-foreground transition-opacity hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none can-hover:opacity-0 can-hover:group-hover/diagram:opacity-100 can-hover:focus-visible:opacity-100"
      >
        <Maximize2 className="size-3.5" />
      </button>
    </div>
  )
}
