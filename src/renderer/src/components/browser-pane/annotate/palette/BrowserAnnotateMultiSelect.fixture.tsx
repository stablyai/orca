import { useRef } from 'react'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { BrowserGrabPayload } from '../../../../../../shared/browser/element-grab/browser-grab-types'
import { PendingBrowserAnnotationCard } from '../delivery/pending-browser-annotation-card'
import { BrowserAnnotateToolPalette } from './BrowserAnnotateToolPalette'
import { setAnnotatePalettePosition } from './annotate-palette-position-store'
import { BrowserAnnotateSelectionBar } from './palette-selection-bar'

const noop = (): void => {}
const settleFit = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 400))

function samplePayload(
  tagName: string,
  selector: string,
  textSnippet: string,
  rect: { x: number; y: number; width: number; height: number }
): BrowserGrabPayload {
  return {
    page: {
      sanitizedUrl: 'https://acme.dev/pricing',
      title: 'Acme Pricing',
      viewportWidth: 960,
      viewportHeight: 540,
      scrollX: 0,
      scrollY: 0,
      devicePixelRatio: 2,
      capturedAt: `2026-12-02T00:00:00.${rect.x}Z`
    },
    target: {
      tagName,
      selector,
      textSnippet,
      htmlSnippet: `<${tagName}>${textSnippet}</${tagName}>`,
      attributes: {},
      accessibility: {
        role: tagName === 'button' ? 'button' : null,
        accessibleName: textSnippet,
        ariaLabel: null,
        ariaLabelledBy: null
      },
      rectViewport: rect,
      rectPage: rect,
      computedStyles: {
        display: 'flex',
        position: 'relative',
        width: `${rect.width}px`,
        height: `${rect.height}px`,
        margin: '0px',
        padding: '8px 16px',
        color: 'rgb(15, 23, 42)',
        backgroundColor: 'rgb(37, 99, 235)',
        border: '0px none',
        borderRadius: '8px',
        fontFamily: 'Geist',
        fontSize: '14px',
        fontWeight: '500',
        lineHeight: '20px',
        textAlign: 'center',
        zIndex: 'auto'
      }
    },
    nearbyText: [],
    ancestorPath: ['main', 'section.pricing'],
    screenshot: null
  }
}

const SAMPLE_PAYLOADS: BrowserGrabPayload[] = [
  samplePayload('h1', 'section.hero > h1.title', 'Simple, transparent pricing', {
    x: 56,
    y: 96,
    width: 340,
    height: 44
  }),
  samplePayload('button', 'button.cta-primary', 'Start free trial', {
    x: 56,
    y: 196,
    width: 148,
    height: 38
  }),
  samplePayload('button', 'button.cta-secondary', 'Contact sales', {
    x: 218,
    y: 196,
    width: 132,
    height: 38
  })
]

function MultiSelectScene({ showCard }: { showCard: boolean }): React.JSX.Element {
  const boundsRef = useRef<HTMLDivElement>(null)
  setAnnotatePalettePosition({ x: 0.5, y: 1 })

  return (
    <div
      ref={boundsRef}
      className="relative h-[500px] overflow-hidden rounded-xl border border-border bg-background"
    >
      <div className="flex h-11 items-center gap-5 border-b border-border px-6 text-sm text-muted-foreground">
        <span className="font-semibold text-foreground">Acme</span>
        <span>Features</span>
        <span className="font-medium text-foreground">Pricing</span>
        <span>Docs</span>
      </div>
      <div className="relative p-10">
        <div className="relative inline-block rounded border-2 border-theme-accent-fill bg-theme-accent-fill/12 px-2 py-1">
          <span className="absolute -top-5 -left-0.5 flex size-4.5 items-center justify-center rounded-full bg-theme-accent-fill text-3xs font-semibold text-theme-accent-foreground shadow">
            1
          </span>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            Simple, transparent pricing
          </h1>
        </div>
        <p className="mt-3 max-w-md text-sm text-muted-foreground">
          Scale seamlessly with usage-based plans built for modern engineering teams.
        </p>
        <div className="mt-6 flex items-center gap-3">
          <div className="relative inline-block rounded border-2 border-theme-accent-fill bg-theme-accent-fill/12 p-0.5">
            <span className="absolute -top-5 -left-0.5 flex size-4.5 items-center justify-center rounded-full bg-theme-accent-fill text-3xs font-semibold text-theme-accent-foreground shadow">
              2
            </span>
            <span className="inline-flex h-9 items-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground">
              Start free trial
            </span>
          </div>
          <div className="relative inline-block rounded border-2 border-theme-accent-fill bg-theme-accent-fill/12 p-0.5">
            <span className="absolute -top-5 -left-0.5 flex size-4.5 items-center justify-center rounded-full bg-theme-accent-fill text-3xs font-semibold text-theme-accent-foreground shadow">
              3
            </span>
            <span className="inline-flex h-9 items-center rounded-md border border-border bg-background px-4 text-sm font-medium text-foreground">
              Contact sales
            </span>
          </div>
        </div>
      </div>

      {!showCard ? (
        <BrowserAnnotateSelectionBar
          selectedPayloads={SAMPLE_PAYLOADS}
          activeTool="annotate"
          onAnnotate={noop}
          onCopy={noop}
          onCut={noop}
          onRemove={noop}
          onClear={noop}
        />
      ) : (
        <PendingBrowserAnnotationCard
          payload={SAMPLE_PAYLOADS[2]}
          payloads={SAMPLE_PAYLOADS}
          worktreeId="sample-worktree"
          resolveAnchor={() => ({ x: 560, y: 245, side: 'right' })}
          portalContainer={boundsRef.current}
          initialDraft={{
            comment: 'Swap [2] and [3], and tighten vertical spacing under [1] to 16px.',
            intent: 'change'
          }}
          onAdd={noop}
          onCancel={noop}
          onRemoveElement={noop}
          onPickMore={noop}
          onCopyElements={noop}
          onCutElements={noop}
          onNavigateElement={noop}
        />
      )}

      <BrowserAnnotateToolPalette
        boundsRef={boundsRef}
        pageId={null}
        ownerPageId="sample-page"
        activeTool="annotate"
        onSelectTool={noop}
        onDone={noop}
        canPickElements
        showKeyHints
        hint=""
        hintIsError={false}
        annotateActions={null}
        grabCopyDone={false}
        grabPicked={false}
        grabCanScreenshot={false}
        onGrabCopy={noop}
        onGrabScreenshot={noop}
        onDrawSlotChange={noop}
        onDrawDensityChange={noop}
      />
    </div>
  )
}

export const multiSelectBar = defineFixture({
  width: 960,
  interact: settleFit,
  render: () => <MultiSelectScene showCard={false} />
})

export const multiSelectAnnotationCard = defineFixture({
  width: 960,
  interact: settleFit,
  render: () => <MultiSelectScene showCard />
})
