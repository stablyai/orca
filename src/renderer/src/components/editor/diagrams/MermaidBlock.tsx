import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Maximize2 } from 'lucide-react'
import type mermaidNamespace from 'mermaid'
import { readableMermaidFlowchartSvg } from '../../../../../shared/document-preview/mermaid-flowchart-contrast'
import { getMermaidConfig } from './mermaid-config'
import {
  readMermaidDiagramSize,
  rememberMermaidDiagramSize,
  type MermaidDiagramSize
} from './mermaid-diagram-size-cache'
import { sanitizeMermaidSvg } from './mermaid-sanitize'
import { bumpMermaidViewEpoch } from './mermaid-view-epoch'
import { readMermaidThemeColors } from './mermaid-theme-colors'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'

type MermaidApi = typeof mermaidNamespace

// Load Mermaid on demand to keep its large bundle out of the eager sidebar markdown path; reuse one module promise.
let mermaidModulePromise: Promise<MermaidApi> | null = null
function loadMermaid(): Promise<MermaidApi> {
  if (!mermaidModulePromise) {
    mermaidModulePromise = import('mermaid').then((mod) => mod.default)
  }
  return mermaidModulePromise
}

/** A diagram with the page background it was themed against. */
export type RenderedMermaidDiagram = { svg: string; background?: string }

type MermaidBlockProps = {
  content: string
  isDark: boolean
  className?: string
  pendingContent?: React.ReactNode
  renderEnabled?: boolean
  onRenderComplete?: () => void
  onExpand?: (diagram: RenderedMermaidDiagram) => void
}

// Serialize Mermaid’s global DOM/parser state; reset the settled queue so old content and ID closures become unreachable.
let renderQueue: Promise<void> = Promise.resolve()

function enqueueRender(fn: () => Promise<void>): void {
  const tail = renderQueue.then(fn, fn).then(() => {
    // Release settled render closures instead of retaining a growing promise chain.
    if (renderQueue === tail) {
      renderQueue = Promise.resolve()
    }
  })
  renderQueue = tail
}

// Mermaid deletes any document element with the render ID, so a diagram retained under Activity must never share one.
// The uppercase letter keeps it out of the lowercase heading slugs the markdown preview renders as IDs.
let renderSequence = 0

function nextMermaidRenderId(): string {
  renderSequence += 1
  return `orcaMermaid${renderSequence}`
}

/** Render SVG with a source/error fallback so invalid syntax cannot break the preview. */
export default function MermaidBlock({
  content,
  isDark,
  className,
  pendingContent,
  renderEnabled = true,
  onRenderComplete,
  onExpand
}: MermaidBlockProps): React.JSX.Element {
  const t = useTranslate()
  const [rendered, setRendered] = useState<{
    content: string
    result: RenderedMermaidDiagram | { error: string }
  } | null>(null)
  // Why: new source waits as source, but a theme change keeps the old diagram until it re-renders.
  const result =
    pendingContent !== undefined && rendered?.content !== content
      ? null
      : (rendered?.result ?? null)

  useEffect(() => {
    if (!renderEnabled) {
      return
    }
    let cancelled = false
    const renderId = nextMermaidRenderId()

    const render = async (): Promise<void> => {
      try {
        const mermaid = await loadMermaid()
        if (cancelled) {
          return
        }
        // Initialize inside the serialized task because global Mermaid config can otherwise change between initialization and render.
        const colors = readMermaidThemeColors()
        mermaid.initialize(getMermaidConfig(isDark, isDark ? colors : undefined))
        const { svg } = await mermaid.render(renderId, content)
        if (!cancelled) {
          // Sanitize explicitly against XSS even if Mermaid’s internal sanitization changes.
          const sanitized = sanitizeMermaidSvg(svg)
          const themedSvg = colors
            ? readableMermaidFlowchartSvg(sanitized, colors.foreground, colors.background)
            : sanitized
          rememberMermaidDiagramSize(content, isDark, themedSvg)
          setRendered({
            content,
            result: { svg: themedSvg, background: colors?.background }
          })
        }
      } catch (err) {
        if (!cancelled) {
          setRendered({
            content,
            result: {
              error:
                err instanceof Error
                  ? err.message
                  : translate(
                      'auto.components.editor.MermaidBlock.invalidSyntax',
                      'Invalid mermaid syntax'
                    )
            }
          })
        }
        // Mermaid can leave its temporary container behind on failure, even for a cancelled render.
        document.getElementById(`d${renderId}`)?.remove()
      }
    }

    enqueueRender(render)
    return () => {
      cancelled = true
    }
  }, [content, isDark, renderEnabled])

  useLayoutEffect(() => {
    if (renderEnabled && rendered?.content === content) {
      onRenderComplete?.()
    }
  }, [content, rendered, renderEnabled, onRenderComplete])

  const reservedSize =
    renderEnabled && result === null ? readMermaidDiagramSize(content, isDark) : null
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
  ) : result && onExpand ? (
    <ExpandableDiagram diagram={result} onExpand={onExpand} />
  ) : (
    <div
      className="mermaid-block"
      dangerouslySetInnerHTML={result ? { __html: result.svg } : undefined}
    />
  )
  return className ? <div className={className}>{diagram}</div> : diagram
}

// Mirrors Mermaid's root SVG attributes so each surface's `.mermaid-block svg` rules size it like the real diagram.
function MermaidSizePlaceholder({ size }: { size: MermaidDiagramSize }): React.JSX.Element {
  return (
    <div className="mermaid-block" aria-hidden="true">
      <svg
        viewBox={`0 0 ${size.width} ${size.height}`}
        width="100%"
        style={{ maxWidth: size.width }}
      />
    </div>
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
  return (
    <div
      className="group/diagram relative cursor-zoom-in"
      onClick={() => {
        // Why: dragging across labels selects text; only a plain click expands.
        if (window.getSelection()?.isCollapsed === false) {
          return
        }
        // Why: closing the viewer returns focus to whatever was focused when it opened.
        buttonRef.current?.focus({ preventScroll: true })
        onExpand(diagram)
      }}
    >
      <div className="mermaid-block" dangerouslySetInnerHTML={{ __html: diagram.svg }} />
      <button
        ref={buttonRef}
        type="button"
        data-orca-export-hide="true"
        aria-label={label}
        title={label}
        onClick={(event) => {
          event.stopPropagation()
          onExpand(diagram)
        }}
        className="absolute top-0 right-0 flex size-6 items-center justify-center rounded-md bg-background/80 text-muted-foreground transition-opacity hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none can-hover:opacity-0 can-hover:group-hover/diagram:opacity-100 can-hover:focus-visible:opacity-100"
      >
        <Maximize2 className="size-3.5" />
      </button>
    </div>
  )
}
