import {
  terminalGridSizeForBox,
  type TerminalFitMetrics
} from '@/lib/pane-manager/terminal-fit/terminal-grid-size-for-box'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import { hasDeferredPaneMetricOptions } from '@/lib/pane-manager/terminal-fit/pane-metric-options-deferral'
import { readTerminalStableCellSize } from '@/lib/pane-manager/terminal-fit/read-terminal-stable-cell-size'
import { mountedTerminalTabEntries } from '../hosted-terminals/mounted-surfaces/mounted-terminal-tab-registry'
import { DEFAULT_TERMINAL_PADDING_Y } from '../../../../shared/terminal/appearance/terminal-padding'

type GridSize = { cols: number; rows: number }

function cssPixels(value: string | undefined): number {
  return Number.parseFloat(value ?? '') || 0
}

/** Height the pane header adds over a bare pane's top padding; split panes always reserve one. */
function paneHeaderExtraHeight(host: HTMLElement): number {
  const style = getComputedStyle(host)
  const declaredPadding = Number.parseFloat(style.getPropertyValue('--pane-padding-y'))
  // Unset means the terminal.css fallback, which mirrors the default.
  const paddingY = Number.isFinite(declaredPadding) ? declaredPadding : DEFAULT_TERMINAL_PADDING_Y
  return (Number.parseFloat(style.marginTop) || 0) - paddingY
}

/** Metrics a new tab's pane will have, read from a mounted pane shaped like one: default font size,
 *  unzoomed (a zoomed pane drops its card), no deferred metric updates, no banner, and its header removed. */
function readDefaultPaneFit(
  defaultFontSize: number
): { metrics: TerminalFitMetrics; inset: { width: number; height: number } } | null {
  for (const [, registered] of mountedTerminalTabEntries()) {
    for (const pane of registered.getManager()?.getPanes() ?? []) {
      if (hasDeferredPaneMetricOptions(pane)) {
        continue
      }
      const { terminal, container } = pane
      const cell = readTerminalStableCellSize(terminal)
      if (
        terminal.options.fontSize !== defaultFontSize ||
        container.hasAttribute('data-pane-zoomed') ||
        container.querySelector(':scope > .pane-top-banner') ||
        !terminal.element ||
        !cell ||
        cell.width <= 0 ||
        cell.height <= 0
      ) {
        continue
      }
      const host = terminal.element.parentElement
      const hostRect = host?.getBoundingClientRect()
      if (!host || !hostRect || hostRect.width <= 0 || hostRect.height <= 0) {
        continue
      }
      const paneRect = container.getBoundingClientRect()
      const containerStyle = getComputedStyle(container)
      const style = getComputedStyle(terminal.element)
      const root = container.closest<HTMLElement>('.terminal-pane-root')
      const rootStyle = root ? getComputedStyle(root) : null
      // The card border sits on the root, and flush groups overhang it with negative margins; both shape the host.
      const rootFrame = (side: 'Top' | 'Right' | 'Bottom' | 'Left'): number =>
        cssPixels(rootStyle?.[`border${side}Width`]) + cssPixels(rootStyle?.[`margin${side}`])
      return {
        metrics: {
          cell: { width: cell.width, height: cell.height },
          padding: {
            top: Number.parseInt(style.paddingTop, 10) || 0,
            right: Number.parseInt(style.paddingRight, 10) || 0,
            bottom: Number.parseInt(style.paddingBottom, 10) || 0,
            left: Number.parseInt(style.paddingLeft, 10) || 0
          },
          scrollback: terminal.options.scrollback,
          scrollbar: terminal.options.scrollbar
        },
        // The new tab's single pane keeps the card border, flush-edge overhang margins, and root inset, but no header.
        inset: {
          width:
            paneRect.width -
            hostRect.width +
            cssPixels(containerStyle.marginLeft) +
            cssPixels(containerStyle.marginRight) +
            cssPixels(rootStyle?.paddingLeft) +
            cssPixels(rootStyle?.paddingRight) +
            rootFrame('Left') +
            rootFrame('Right'),
          height:
            paneRect.height -
            hostRect.height -
            paneHeaderExtraHeight(host) +
            cssPixels(containerStyle.marginTop) +
            cssPixels(containerStyle.marginBottom) +
            cssPixels(rootStyle?.paddingTop) +
            cssPixels(rootStyle?.paddingBottom) +
            rootFrame('Top') +
            rootFrame('Bottom')
        }
      }
    }
  }
  return null
}

// Content area minus a lone group's body (its tab row and border), last seen on a single-group workspace.
let singleGroupBodyInset: { width: number; height: number } | null = null
let cachedGridSizes: {
  cacheKey: string
  value: TerminalGroupGridSizes
  cell: { width: number; height: number }
} | null = null
let activeWorkbenchGridSizeObservers = 0

export type TerminalGridSizeSettings = {
  terminalFontSize?: number
  terminalFontFamily?: string
  terminalLineHeight?: number
  terminalFontWeight?: number | string
  terminalScrollbackRows?: number
  terminalPaddingX?: number
  terminalPaddingY?: number
}

function terminalGridSizeCacheKey(
  defaultFontSize: number,
  settings?: TerminalGridSizeSettings | null
): string {
  const dpr = typeof window !== 'undefined' ? window.devicePixelRatio : 1
  return `${defaultFontSize}|${settings?.terminalFontFamily ?? ''}|${settings?.terminalLineHeight ?? ''}|${settings?.terminalFontWeight ?? ''}|${settings?.terminalScrollbackRows ?? ''}|${settings?.terminalPaddingX ?? ''}|${settings?.terminalPaddingY ?? ''}|${dpr}`
}

/** Mark cached DOM grid measurements stale after layout resize, fit, mount/unmount, or font change. */
export function invalidateTerminalGroupGridSizes(): void {
  cachedGridSizes = null
}

/** Reset module-level grid-size cache state between unit tests. */
export function resetTerminalGroupGridSizesForTests(): void {
  cachedGridSizes = null
  singleGroupBodyInset = null
  activeWorkbenchGridSizeObservers = 0
}

/** Track active workbench ResizeObservers so syncRuntimeGraph avoids forced layout reads when observed. */
export function trackTerminalGroupGridSizeObserver(delta: 1 | -1, insideWorkbench = true): void {
  if (insideWorkbench) {
    activeWorkbenchGridSizeObservers = Math.max(0, activeWorkbenchGridSizeObservers + delta)
  }
  cachedGridSizes = null
}

/**
 * Pure-JS gate for pane-fit grid rechecks: inner pane splits/fits keep the same cell metrics and
 * settings, while initial mount, deferred option flushes, font loads, and DPR shifts re-measure.
 */
export function shouldRecheckTerminalGroupGridSizesOnPaneFit(
  pane: ManagedPane,
  defaultFontSize: number,
  settings?: TerminalGridSizeSettings | null
): boolean {
  if (activeWorkbenchGridSizeObservers === 0 || cachedGridSizes === null) {
    return true
  }
  if (terminalGridSizeCacheKey(defaultFontSize, settings) !== cachedGridSizes.cacheKey) {
    return true
  }
  if (pane.terminal.options.fontSize !== defaultFontSize || hasDeferredPaneMetricOptions(pane)) {
    return false
  }
  const cell = readTerminalStableCellSize(pane.terminal)
  if (!cell) {
    return false
  }
  return cell.width !== cachedGridSizes.cell.width || cell.height !== cachedGridSizes.cell.height
}

/** Cached grid-size lookup for high-frequency graph syncs; bypasses forced DOM reflow when observed and clean. */
export function getCachedTerminalGroupGridSizes(
  defaultFontSize: number,
  settings?: TerminalGridSizeSettings | null
): TerminalGroupGridSizes | undefined {
  const cacheKey = terminalGridSizeCacheKey(defaultFontSize, settings)
  if (
    activeWorkbenchGridSizeObservers > 0 &&
    cachedGridSizes !== null &&
    cachedGridSizes.cacheKey === cacheKey
  ) {
    return cachedGridSizes.value
  }
  cachedGridSizes = null
  const measured = measureTerminalGroupGridSizesWithCell(defaultFontSize)
  if (activeWorkbenchGridSizeObservers > 0 && measured !== undefined) {
    cachedGridSizes = { cacheKey, value: measured.value, cell: measured.cell }
  }
  return measured?.value
}

export type TerminalGroupGridSizes = {
  groups: Record<string, GridSize>
  /** What a workspace with one group gets: every workspace shares the same content area. */
  singleGroupWorkspace?: GridSize
}

/** The grid an unsplit terminal would get in each shown tab group, and in a single-group workspace
 *  that is not shown; undefined until a pane at the default font is measurable. */
export function measureTerminalGroupGridSizes(
  defaultFontSize: number
): TerminalGroupGridSizes | undefined {
  return measureTerminalGroupGridSizesWithCell(defaultFontSize)?.value
}

function measureTerminalGroupGridSizesWithCell(
  defaultFontSize: number
): { value: TerminalGroupGridSizes; cell: { width: number; height: number } } | undefined {
  const fit = readDefaultPaneFit(defaultFontSize)
  if (!fit) {
    return undefined
  }
  const gridFor = (rect: { width: number; height: number }): GridSize =>
    terminalGridSizeForBox(
      { width: rect.width - fit.inset.width, height: rect.height - fit.inset.height },
      fit.metrics
    )
  const groups: Record<string, GridSize> = {}
  const shownBodies: { body: HTMLElement; rect: DOMRect }[] = []
  for (const body of document.querySelectorAll<HTMLElement>('[data-tab-group-body-id]')) {
    const groupId = body.dataset.tabGroupBodyId
    const rect = body.getBoundingClientRect()
    if (groupId && rect.width > 0 && rect.height > 0) {
      groups[groupId] = gridFor(rect)
      shownBodies.push({ body, rect })
    }
  }
  const contentElement = document.querySelector('[data-terminal-workbench-container]')
  const content = contentElement?.getBoundingClientRect()
  if (!contentElement || !content || content.width <= 0 || content.height <= 0) {
    return { value: { groups }, cell: fit.metrics.cell }
  }
  // The floating terminal panel's body lies outside the content area and is never the lone group.
  const contentBodies = shownBodies.filter(({ body }) => contentElement.contains(body))
  if (contentBodies.length === 1) {
    const body = contentBodies[0].rect
    singleGroupBodyInset = {
      width: content.width - body.width,
      height: content.height - body.height
    }
  }
  return {
    value: singleGroupBodyInset
      ? {
          groups,
          singleGroupWorkspace: gridFor({
            width: content.width - singleGroupBodyInset.width,
            height: content.height - singleGroupBodyInset.height
          })
        }
      : { groups },
    cell: fit.metrics.cell
  }
}
