import { Camera, Check, Copy, GripVertical, Hourglass, X, type LucideIcon } from 'lucide-react'
import type { CSSProperties, RefObject } from 'react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import type { usePaletteDrag } from './use-palette-drag'

/** Grab's Copy and Screenshot; both act on the picked element (C and S keys still act on the hovered one). */
export function PaletteGrabActions({
  short: shortActions,
  copyDone: grabCopyDone,
  picked: grabPicked,
  canScreenshot: grabCanScreenshot,
  onCopy: onGrabCopy,
  onScreenshot: onGrabScreenshot
}: {
  short: boolean
  copyDone: boolean
  picked: boolean
  canScreenshot: boolean
  onCopy: () => void
  onScreenshot: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const pickFirstLabel = t('browser.annotatePalette.pickFirst', 'Pick an element first')
  return (
    <>
      {/* The span carries the tooltip: a disabled button gets no pointer events. */}
      <span
        className="flex shrink-0"
        title={
          grabPicked
            ? t('browser.annotatePalette.copyTitle', 'Copy the picked element')
            : pickFirstLabel
        }
      >
        <Button
          size={shortActions ? 'icon-xs' : 'xs'}
          variant="outline"
          onClick={onGrabCopy}
          disabled={!grabPicked}
          aria-label={t('browser.annotatePalette.copy', 'Copy')}
        >
          {grabCopyDone ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
          {shortActions
            ? null
            : grabCopyDone
              ? t('browser.annotatePalette.copied', 'Copied')
              : t('browser.annotatePalette.copy', 'Copy')}
        </Button>
      </span>
      <span
        className="flex shrink-0"
        title={
          grabCanScreenshot
            ? t(
                'browser.annotatePalette.screenshotTitle',
                'Copy a screenshot of the picked element'
              )
            : pickFirstLabel
        }
      >
        <Button
          size={shortActions ? 'icon-xs' : 'xs'}
          variant="outline"
          onClick={onGrabScreenshot}
          disabled={!grabCanScreenshot}
          aria-label={t('browser.annotatePalette.screenshot', 'Screenshot')}
        >
          <Camera className="size-3.5" />
          {shortActions ? null : t('browser.annotatePalette.screenshot', 'Screenshot')}
        </Button>
      </span>
    </>
  )
}

/** Leaves the mode. Leaving Draw with strokes drops them (with an Undo toast), so it says Discard there. */
export function PaletteDoneButton({
  discardsDrawing,
  onDone,
  popupSide = 'top',
  tooltipOffset
}: {
  discardsDrawing: boolean
  onDone: () => void
  popupSide?: 'top' | 'bottom'
  tooltipOffset: number
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          size="icon-xs"
          variant="ghost"
          className="order-1 size-6.5 shrink-0"
          onClick={onDone}
          aria-label={
            discardsDrawing
              ? t('browser.annotatePalette.discardDrawing', 'Discard drawing')
              : t('browser.annotatePalette.done', 'Done')
          }
          aria-keyshortcuts="Escape"
        >
          <X className="size-3.5" />
        </Button>
      </TooltipTrigger>
      <TooltipContent data-annotate-palette-tooltip="" side={popupSide} sideOffset={tooltipOffset}>
        {discardsDrawing
          ? t('browser.annotatePalette.discardDrawingTitle', 'Discard drawing (Esc)')
          : t('browser.annotatePalette.doneTitle', 'Done (Esc)')}
      </TooltipContent>
    </Tooltip>
  )
}

/**
 * The palette's move handle: drag it anywhere, or use the arrow keys. A slider for the horizontal value (as it
 * was before the palette moved vertically), with the vertical place spoken in its value text.
 */
export function PaletteGrip({
  percent,
  verticalPercent,
  dragging,
  gripProps,
  popupSide = 'top',
  tooltipOffset
}: {
  percent: number
  verticalPercent: number
  dragging: boolean
  gripProps: ReturnType<typeof usePaletteDrag>['gripProps']
  popupSide?: 'top' | 'bottom'
  tooltipOffset: number
}): React.JSX.Element {
  const t = useTranslate()
  const altKeyLabel = getShortcutPlatform() === 'darwin' ? '⌥' : 'Alt'
  const sideLabel =
    percent < 34
      ? t('browser.annotatePalette.positionLeft', 'Left')
      : percent > 66
        ? t('browser.annotatePalette.positionRight', 'Right')
        : t('browser.annotatePalette.positionCenter', 'Center')
  const vertical =
    verticalPercent < 34
      ? t('browser.annotatePalette.positionTop', 'Top')
      : verticalPercent > 66
        ? t('browser.annotatePalette.positionBottom', 'Bottom')
        : t('browser.annotatePalette.positionMiddle', 'Middle')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div
          role="slider"
          tabIndex={0}
          aria-orientation="horizontal"
          aria-label={t('browser.annotatePalette.move', 'Move toolbar')}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          aria-valuetext={t(
            'browser.annotatePalette.positionValueBothAxes',
            '{{side}} {{percent}}%, {{vertical}} {{verticalPercent}}%',
            { side: sideLabel, percent, vertical, verticalPercent }
          )}
          className={cn(
            'order-0 flex h-6.5 w-6 shrink-0 touch-none items-center justify-center rounded-md text-popover-foreground/60 hover:text-popover-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
            dragging ? 'cursor-grabbing' : 'cursor-grab'
          )}
          {...gripProps}
        >
          <GripVertical className="size-3" />
        </div>
      </TooltipTrigger>
      <TooltipContent data-annotate-palette-tooltip="" side={popupSide} sideOffset={tooltipOffset}>
        {t(
          'browser.annotatePalette.moveAnywhereTooltip',
          'Drag or use arrow keys to move · double-click to reset · hold {{key}} to see under',
          { key: altKeyLabel }
        )}
      </TooltipContent>
    </Tooltip>
  )
}

export function PaletteHintPill({
  hintRef,
  hint,
  hintIsError,
  seeThrough,
  hintPlacement
}: {
  hintRef: RefObject<HTMLDivElement | null>
  hint: string
  hintIsError: boolean
  seeThrough: boolean
  hintPlacement: CSSProperties
}): React.JSX.Element {
  return (
    <div
      ref={hintRef}
      data-browser-annotate-hint=""
      className={cn(
        'pointer-events-none absolute z-40 rounded-md break-words border border-floating-border bg-floating-surface px-2 py-0.5 text-2xs shadow-[0_1px_2px_rgba(0,0,0,0.12)] backdrop-blur-[14px]',
        'transition-opacity duration-100',
        seeThrough && 'opacity-15',
        hintIsError ? 'text-destructive' : 'text-popover-foreground/80'
      )}
      style={hintPlacement}
    >
      {hint}
    </div>
  )
}

export function PaletteToolOptionButton({
  toolKey,
  icon: BaseIcon,
  label,
  tooltip,
  checked,
  unavailable,
  waiting,
  waitingMessage,
  unavailableReason,
  showKeyHints,
  showToolLabels,
  shortActions,
  tooltipOpen,
  tooltipSide,
  tooltipOffset,
  onTooltipOpenChange,
  buttonRef,
  onSelect,
  onMoveFocus
}: {
  toolKey: 'A' | 'G' | 'D'
  icon: LucideIcon
  label: string
  tooltip: string
  checked: boolean
  unavailable: boolean
  waiting: boolean
  waitingMessage: string
  unavailableReason?: string
  showKeyHints: boolean
  showToolLabels: boolean
  shortActions: boolean
  tooltipOpen: boolean
  tooltipSide: 'top' | 'bottom'
  tooltipOffset: number
  onTooltipOpenChange: (open: boolean) => void
  buttonRef: (node: HTMLButtonElement | null) => void
  onSelect: () => void
  onMoveFocus: (step: number) => void
}): React.JSX.Element {
  const Icon = waiting ? Hourglass : BaseIcon
  const accessibleLabel = waiting ? `${label} · ${waitingMessage}` : label
  return (
    <Tooltip open={tooltipOpen} onOpenChange={onTooltipOpenChange}>
      <TooltipTrigger asChild>
        <button
          ref={buttonRef}
          type="button"
          aria-pressed={checked}
          aria-busy={waiting || undefined}
          aria-label={accessibleLabel}
          aria-keyshortcuts={showKeyHints ? toolKey : undefined}
          tabIndex={checked ? 0 : -1}
          // aria-disabled, not disabled: a disabled button shows no tooltip, and this one says why.
          aria-disabled={unavailable || undefined}
          className={cn(
            'flex h-6.5 items-center gap-1.5 rounded-md font-medium whitespace-nowrap transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-popover focus-visible:outline-none aria-disabled:opacity-50',
            showToolLabels ? 'px-2' : shortActions ? 'w-6 justify-center' : 'w-7 justify-center',
            checked
              ? 'bg-theme-accent-fill text-theme-accent-foreground shadow-[0_2px_8px_color-mix(in_srgb,var(--color-theme-accent-fill)_55%,transparent)]'
              : 'text-popover-foreground/80 hover:bg-accent/70 hover:text-popover-foreground'
          )}
          onClick={() => {
            if (!unavailable) {
              onSelect()
            }
          }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
              event.preventDefault()
              onMoveFocus(event.key === 'ArrowRight' ? 1 : -1)
            }
          }}
        >
          <Icon className="size-3.5 shrink-0" />
          {showToolLabels ? <span>{label}</span> : null}
        </button>
      </TooltipTrigger>
      <TooltipContent
        data-annotate-palette-tooltip=""
        side={tooltipSide}
        sideOffset={tooltipOffset}
      >
        {unavailable && unavailableReason ? unavailableReason : waiting ? accessibleLabel : tooltip}
      </TooltipContent>
    </Tooltip>
  )
}
