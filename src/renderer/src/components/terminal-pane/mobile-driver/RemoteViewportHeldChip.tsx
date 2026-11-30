import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import { Monitor } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { FitHoldMode } from '@/lib/pane-manager/terminal-fit/mobile-fit-overrides'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'

type Grid = { cols: number; rows: number }
type MeasurablePane = {
  container: ManagedPane['container']
  fitAddon: Pick<ManagedPane['fitAddon'], 'proposeDimensions'>
}

/** Only a visibly different grid needs explaining; an equal owner grid looks native here. */
export function shouldShowRemoteViewportHeldChip(
  fitMode: FitHoldMode | null,
  ownerGrid: Grid | null,
  paneGrid: Grid | null
): boolean {
  return Boolean(
    fitMode === 'remote-desktop-fit' &&
    ownerGrid &&
    paneGrid &&
    paneGrid.cols > 0 &&
    paneGrid.rows > 0 &&
    (ownerGrid.cols !== paneGrid.cols || ownerGrid.rows !== paneGrid.rows)
  )
}

// Another desktop or web client owns this PTY's size; typing here also reclaims it.
export function RemoteViewportHeldChip({ onFitHere }: { onFitHere: () => void }): ReactElement {
  const t = useTranslate()
  const labelId = useId()
  return (
    <div
      role="group"
      aria-labelledby={labelId}
      className="pane-title-held-viewport mr-1.5 ml-auto flex h-6 min-w-0 items-center gap-1.5 rounded-full border border-border bg-card pr-0.5 pl-2 font-sans text-xs font-medium text-card-foreground shadow-xs [.pane-title-recent-images+&]:ml-1"
    >
      <Monitor className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span id={labelId} className="min-w-0 truncate">
        {t(
          'auto.components.terminal.pane.RemoteViewportHeldChip.sizedElsewhere',
          'Sized for another window'
        )}
      </span>
      <Button
        type="button"
        variant="default"
        size="pill-inset"
        className="shrink-0"
        onClick={(event) => {
          event.stopPropagation()
          onFitHere()
        }}
      >
        {t('auto.components.terminal.pane.RemoteViewportHeldChip.fitHere', 'Fit here')}
      </Button>
    </div>
  )
}

const OTHER_HEADER_ROW_SELECTOR = '[data-has-title], [data-has-recent-images]'

/** Measures the pane, reserves its header row while the pill shows, and hands the pill to that row. */
export function HeldPaneRemoteViewportChip({
  pane,
  ownerGrid,
  onFitHere,
  renderHeader
}: {
  pane: MeasurablePane
  ownerGrid: Grid
  onFitHere: (paneGrid: Grid) => void
  renderHeader: (chip: ReactElement | null) => ReactElement | null
}): ReactElement | null {
  const { cols: ownerCols, rows: ownerRows } = ownerGrid
  const [heldGrid, setHeldGrid] = useState(() => {
    const grid = proposePaneGrid(pane)
    return shouldShowRemoteViewportHeldChip('remote-desktop-fit', ownerGrid, grid) ? grid : null
  })
  const heldGridRef = useRef(heldGrid)
  useEffect(() => {
    const owner = { cols: ownerCols, rows: ownerRows }
    const remeasure = (): void => {
      const next = proposePaneGrid(pane)
      // A grid that matches only because the pill's own row shrank the pane still differs without it.
      const keepOwnRow =
        heldGridRef.current !== null &&
        sameGrid(next, owner) &&
        !pane.container.matches(OTHER_HEADER_ROW_SELECTOR)
      const held =
        keepOwnRow || shouldShowRemoteViewportHeldChip('remote-desktop-fit', owner, next)
          ? next
          : null
      heldGridRef.current = held
      setHeldGrid((prev) => (sameGrid(prev, held) ? prev : held))
    }
    remeasure()
    const observer = new ResizeObserver(remeasure)
    observer.observe(pane.container)
    return () => observer.disconnect()
  }, [pane, ownerCols, ownerRows])
  const isHeld = heldGrid !== null
  useLayoutEffect(() => {
    if (!isHeld) {
      return
    }
    pane.container.setAttribute('data-has-held-viewport', '')
    return () => pane.container.removeAttribute('data-has-held-viewport')
  }, [pane.container, isHeld])
  return renderHeader(
    heldGrid ? <RemoteViewportHeldChip onFitHere={() => onFitHere(heldGrid)} /> : null
  )
}

function sameGrid(a: Grid | null, b: Grid | null): boolean {
  return a === b || (a !== null && b !== null && a.cols === b.cols && a.rows === b.rows)
}

function proposePaneGrid(pane: MeasurablePane): Grid | null {
  try {
    const proposed = pane.fitAddon.proposeDimensions()
    return proposed && proposed.cols > 0 && proposed.rows > 0
      ? { cols: proposed.cols, rows: proposed.rows }
      : null
  } catch {
    return null
  }
}
