import { createPortal } from 'react-dom'
import {
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type JSX,
  type KeyboardEvent,
  type RefObject
} from 'react'
import { ArrowLeft, ArrowRight, X } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import {
  getContextualTour,
  type ContextualTourId,
  type ContextualTourStepPlacement,
  type ContextualTourStepControl,
  type ContextualTourStepAction
} from '#shared/feature-education/contextual-tours/contextual-tours'
import { contextualTourLeavesFocusInPage } from '#shared/feature-education/contextual-tours/contextual-tour-action-steps'
import { ContextualTourArrow } from './ContextualTourArrow'
import { ContextualTourControl } from './ContextualTourControl'
import { usePendingWorkspaceView } from './sidebar-view-choice'
import { ContextualTourProgressDots } from './ContextualTourProgressDots'
import {
  watchContextualTourFloatingPosition,
  type ContextualTourFloatingPosition,
  type ContextualTourPanelPlacement
} from './contextual-tour-floating-position'
import { useTranslate } from '@/i18n/use-translate'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import {
  handleContextualTourGlobalKeyDown,
  handleContextualTourOverlayKeyDown
} from './contextual-tour-keyboard'

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

export type ActiveTourRenderState = {
  rect: DOMRect
  targetElement: Element
  progress: { current: number; total: number }
  title: string
  badge?: 'new'
  body: string
  control?: ContextualTourStepControl
  primaryAction?: ContextualTourStepAction
  secondaryAction?: ContextualTourStepAction
  preferredPlacement?: ContextualTourStepPlacement
  alignStart?: boolean
  targetPulse?: boolean
  isLastStep: boolean
  isFirstStep: boolean
  panelHost: HTMLElement | null
}

type ContextualTourOverlaySurfaceProps = {
  activeTourId: ContextualTourId
  renderState: ActiveTourRenderState
  panelRef: RefObject<HTMLElement | null>
  panelHost: HTMLElement | null
  onSkip: (id: ContextualTourId) => void
  onBack: () => void
  onNext: () => void
  onStepAction: (action: ContextualTourStepAction) => void
  onOverlayKeyDownCapture: (event: KeyboardEvent<HTMLDivElement>) => void
}

function disposeContextualTourGlobalKeyGuard(): void {
  if (typeof window === 'undefined') {
    return
  }
  const guardedWindow = window as Window & {
    __orcaContextualTourGlobalKeyGuardInstalled?: boolean
  }
  if (!guardedWindow.__orcaContextualTourGlobalKeyGuardInstalled) {
    return
  }
  removeAppKeyListener('keydown', handleContextualTourGlobalKeyDown)
  delete guardedWindow.__orcaContextualTourGlobalKeyGuardInstalled
}

if (typeof window !== 'undefined') {
  const guardedWindow = window as Window & {
    __orcaContextualTourGlobalKeyGuardInstalled?: boolean
  }
  if (!guardedWindow.__orcaContextualTourGlobalKeyGuardInstalled) {
    guardedWindow.__orcaContextualTourGlobalKeyGuardInstalled = true
    addAppKeyListener('keydown', handleContextualTourGlobalKeyDown)
  }
}

if (import.meta !== undefined && import.meta.hot) {
  // Dispose the global key guard on HMR to avoid retaining old module closures.
  import.meta.hot.dispose(disposeContextualTourGlobalKeyGuard)
}

const PANEL_BASE_CLASSES =
  'orca-contextual-tour-panel rounded-lg border border-border text-popover-foreground backdrop-blur-[2px]'

// A duration alone also transitions left and top, which flies the panel in from the window's corner.
const PANEL_ENTER_CLASSES =
  'transition-none animate-in fade-in-0 duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:duration-150'

// Each drifts away from what it points at.
const PANEL_DRIFT_CLASSES = {
  top: 'motion-safe:slide-in-from-bottom-2',
  right: 'motion-safe:slide-in-from-left-2',
  bottom: 'motion-safe:slide-in-from-top-2',
  left: 'motion-safe:slide-in-from-right-2'
} satisfies Record<ContextualTourPanelPlacement, string>

function ContextualTourActions({
  renderState,
  onBack,
  onNext,
  onStepAction
}: Pick<
  ContextualTourOverlaySurfaceProps,
  'renderState' | 'onBack' | 'onNext' | 'onStepAction'
>): JSX.Element {
  const t = useTranslate()
  const pendingView = usePendingWorkspaceView()
  const defaultPrimaryAction = {
    kind: renderState.isLastStep ? 'complete' : 'next',
    label: renderState.isLastStep
      ? t('auto.components.contextual.tours.ContextualTourOverlaySurface.complete', 'Finish')
      : t('auto.components.contextual.tours.contextual.tour.overlay.measurement.38b3155418', 'Next')
  } satisfies ContextualTourStepAction
  const primaryAction = renderState.primaryAction ?? defaultPrimaryAction
  return (
    <div className="mt-3.5 flex items-center justify-between gap-3">
      <ContextualTourProgressDots
        current={renderState.progress.current}
        total={renderState.progress.total}
      />
      <div className="flex items-center gap-1.5">
        {!renderState.isFirstStep ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            aria-label={t(
              'auto.components.contextual.tours.ContextualTourOverlaySurface.4a9568f773',
              'Back'
            )}
            onClick={onBack}
          >
            <ArrowLeft />
            {t('auto.components.contextual.tours.ContextualTourOverlaySurface.4a9568f773', 'Back')}
          </Button>
        ) : null}
        {renderState.secondaryAction ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => onStepAction(renderState.secondaryAction!)}
          >
            {renderState.secondaryAction.label}
          </Button>
        ) : null}
        <Button
          type="button"
          size="xs"
          disabled={renderState.control?.kind === 'sidebar-list-view' && pendingView !== undefined}
          onClick={
            primaryAction.kind === defaultPrimaryAction.kind &&
            primaryAction.label === defaultPrimaryAction.label
              ? onNext
              : () => onStepAction(primaryAction)
          }
        >
          {primaryAction.label}
          {primaryAction.kind === 'next' && !renderState.isLastStep ? <ArrowRight /> : null}
        </Button>
      </div>
    </div>
  )
}

export function ContextualTourOverlaySurface({
  activeTourId,
  renderState,
  panelRef,
  panelHost,
  onSkip,
  onBack,
  onNext,
  onStepAction,
  onOverlayKeyDownCapture
}: ContextualTourOverlaySurfaceProps): JSX.Element {
  const t = useTranslate()
  const arrowRef = useRef<SVGSVGElement | null>(null)
  const [floatingPosition, setFloatingPosition] = useState<ContextualTourFloatingPosition | null>(
    null
  )
  // Not before it is placed, or the motion plays from the window's corner.
  const enterClass =
    floatingPosition &&
    cn(PANEL_ENTER_CLASSES, PANEL_DRIFT_CLASSES[floatingPosition.panelPlacement])
  const isSidebarView = renderState.control?.kind === 'sidebar-list-view'
  const panelHostSlot = panelHost?.getAttribute('data-slot')
  const hostedPanelClass = cn(
    PANEL_BASE_CLASSES,
    enterClass,
    panelHostSlot === 'sheet-content'
      ? 'absolute z-[80] w-[min(20rem,calc(100%-1.5rem))]'
      : 'absolute z-[80] w-[min(20rem,calc(100%-2rem))]'
  )
  const floatingPanelClass = cn(
    PANEL_BASE_CLASSES,
    enterClass,
    'fixed',
    // Room for each view's caption on one line.
    isSidebarView ? 'w-[min(24rem,calc(100vw-1.5rem))]' : 'w-[min(20rem,calc(100vw-1.5rem))]'
  )

  const stepKey = `${activeTourId}-${renderState.progress.current}`
  const showTargetRings = renderState.targetPulse === true
  const targetRingStyle = showTargetRings
    ? ({
        left: renderState.rect.left,
        top: renderState.rect.top,
        width: renderState.rect.width,
        height: renderState.rect.height
      } satisfies CSSProperties)
    : undefined
  const unresolvedPanelPosition = {
    left: 0,
    top: 0,
    visibility: 'hidden'
  } satisfies CSSProperties

  useLayoutEffect(() => {
    const panelElement = panelRef.current
    const arrowElement = arrowRef.current
    if (!panelElement || !arrowElement) {
      setFloatingPosition(null)
      return
    }

    // Hide until the new step’s first measurement; continuous tracking must not blink an existing step.
    setFloatingPosition(null)
    return watchContextualTourFloatingPosition({
      arrowElement,
      floatingElement: panelElement,
      panelHost,
      preferredPlacement: renderState.preferredPlacement,
      alignStart: renderState.alignStart,
      arrowAtStart: renderState.alignStart,
      targetElement: renderState.targetElement,
      onPosition: setFloatingPosition
    })
  }, [
    panelHost,
    panelRef,
    renderState.alignStart,
    renderState.preferredPlacement,
    renderState.targetElement
  ])

  const panel = (
    <section
      ref={panelRef}
      aria-live="polite"
      aria-label={renderState.title}
      data-contextual-tour-panel={activeTourId}
      data-focus-behavior={
        contextualTourLeavesFocusInPage(getContextualTour(activeTourId)) ? 'passive' : undefined
      }
      data-placement={floatingPosition?.panelPlacement ?? undefined}
      role="dialog"
      tabIndex={-1}
      className={panelHost ? hostedPanelClass : floatingPanelClass}
      style={floatingPosition?.panelPosition ?? unresolvedPanelPosition}
    >
      <ContextualTourArrow
        arrowRef={arrowRef}
        placement={floatingPosition?.panelPlacement ?? renderState.preferredPlacement ?? 'right'}
        style={floatingPosition?.arrowPosition ?? { visibility: 'hidden' }}
      />
      <div
        key={stepKey}
        className={cn(
          'animate-in fade-in-0 duration-150 ease-out p-4',
          isSidebarView &&
            'max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain scrollbar-sleek'
        )}
      >
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          data-contextual-tour-dismiss=""
          aria-label={
            renderState.isLastStep
              ? t(
                  'auto.components.contextual.tours.ContextualTourOverlaySurface.d974f32a83',
                  'Dismiss tour'
                )
              : t(
                  'auto.components.contextual.tours.ContextualTourOverlaySurface.4f86e2a10b',
                  'Skip tour'
                )
          }
          onClick={() => onSkip(activeTourId)}
          className="absolute right-2 top-2 text-muted-foreground hover:text-foreground"
        >
          <X />
        </Button>
        <h2 className="flex items-center gap-2 pr-6 text-sm font-semibold tracking-tight text-foreground">
          {renderState.badge === 'new' ? (
            <Badge variant="secondary">{t('components.contextualTours.badgeNew', 'New')}</Badge>
          ) : null}
          <span className="min-w-0">{renderState.title}</span>
        </h2>
        {renderState.body ? (
          <p className="mt-1.5 text-xs leading-5 text-pretty text-muted-foreground">
            {renderState.body}
          </p>
        ) : null}
        {renderState.control ? <ContextualTourControl control={renderState.control} /> : null}
        <ContextualTourActions
          renderState={renderState}
          onBack={onBack}
          onNext={onNext}
          onStepAction={onStepAction}
        />
      </div>
    </section>
  )

  return (
    <div
      className={cn(
        // Tours leave underlying UI interactive; only the callout panel captures pointer events.
        'fixed inset-0 z-[70] pointer-events-none'
      )}
      data-contextual-tour-overlay={activeTourId}
      role="presentation"
      onKeyDownCapture={onOverlayKeyDownCapture}
    >
      {showTargetRings ? (
        <div
          aria-hidden="true"
          className="orca-contextual-tour-target-rings fixed z-[75]"
          data-contextual-tour-target-rings=""
          style={targetRingStyle}
        />
      ) : null}
      <div className="pointer-events-auto">
        {panelHost ? createPortal(panel, panelHost) : panel}
      </div>
    </div>
  )
}

export { handleContextualTourOverlayKeyDown }

export function getContextualTourFocusableElements(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (element) => element.getClientRects().length > 0 || element === document.activeElement
  )
}
