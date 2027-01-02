import type { PaneStyleOptions, ManagedPaneInternal } from '../pane-manager-types'
import { applyDividerEqualizeHint } from './pane-divider-equalize-hint'
import { attachDividerDrag, disposeDividerDrag, type DividerCallbacks } from './pane-divider-drag'

export function createDivider(isVertical: boolean, callbacks: DividerCallbacks): HTMLElement {
  const divider = document.createElement('div')
  divider.className = `pane-divider ${isVertical ? 'is-vertical' : 'is-horizontal'}`
  // CSS sizes the line (the divider thickness setting) and widens the grab area over a neighbor.
  divider.style.cursor = isVertical ? 'col-resize' : 'row-resize'
  divider.style.flex = 'none'
  divider.style.position = 'relative'
  // Double-click equalize is easy to miss. A native tooltip teaches it without
  // permanent chrome (#9644). The gesture itself stays equalizePaneSplitSizes.
  applyDividerEqualizeHint(divider, isVertical)

  attachDividerDrag(divider, isVertical, callbacks)
  return divider
}

export function disposeDivider(divider: HTMLElement): void {
  disposeDividerDrag(divider)
}

export function disposeDividersIn(root: HTMLElement): void {
  const dividers = root.querySelectorAll('.pane-divider')
  for (const divider of dividers) {
    disposeDivider(divider as HTMLElement)
  }
}

export function applyActivePaneStyles(
  panes: Iterable<ManagedPaneInternal>,
  activePaneId: number | null,
  styleOptions: PaneStyleOptions
): void {
  const { activePaneOpacity = 1, inactivePaneOpacity = 1, opacityTransitionMs = 0 } = styleOptions

  const transition = opacityTransitionMs > 0 ? `opacity ${opacityTransitionMs}ms ease` : ''

  for (const pane of panes) {
    const isActive = pane.id === activePaneId
    pane.container.style.opacity = String(isActive ? activePaneOpacity : inactivePaneOpacity)
    pane.container.style.transition = transition
    pane.container.toggleAttribute('data-active-pane', isActive)
  }
}

export function applyRootBackground(root: HTMLElement, styleOptions: PaneStyleOptions): void {
  if (styleOptions.splitBackground) {
    root.style.setProperty('--orca-pane-surface', styleOptions.splitBackground)
  }
  // Unset, terminal.css's own default applies.
  for (const [name, padding] of [
    ['--pane-padding-x', styleOptions.paddingX],
    ['--pane-padding-y', styleOptions.paddingY]
  ] as const) {
    if (padding === undefined) {
      root.style.removeProperty(name)
    } else {
      root.style.setProperty(name, `${padding}px`)
    }
  }
  // Divider thickness setting; terminal.css sizes every .pane-divider (and its crossing joins) from this.
  if (styleOptions.dividerThicknessPx !== undefined) {
    root.style.setProperty(
      '--orca-terminal-divider-thickness',
      `${styleOptions.dividerThicknessPx}px`
    )
  } else {
    root.style.removeProperty('--orca-terminal-divider-thickness')
  }
}
