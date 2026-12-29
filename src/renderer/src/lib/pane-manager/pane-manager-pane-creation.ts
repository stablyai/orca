import { focusPanePreservingOverlays } from './pane-focus/pane-overlay-focus'
import type {
  ManagedPane,
  ManagedPaneInternal,
  PaneManagerOptions,
  PaneActivationOptions
} from './pane-manager-types'
import type { PaneManagerHost } from './pane-manager-host'
import { applyActivePaneStyles, applyRootBackground } from './pane-layout/pane-divider'
import { openTerminal } from './pane-lifecycle'
import { applyPaneRootFillStyle } from './pane-layout/pane-tree-ops'
import { createPaneDOM } from '@/lib/pane-manager/pane-dom-creation'
import { shouldFollowMouseFocus } from './pane-focus/focus-follows-mouse'
import { toPublicPane } from './pane-public-view'
import { maybeStartTerminalRenderDesyncSentinel } from '@/lib/pane-manager/render-health/terminal-render-desync-trigger'
import { shouldUseTerminalWebgl } from './terminal-rendering/pane-webgl-renderer'

// A restored terminal may become clickable before the startup import finishes.
maybeStartTerminalRenderDesyncSentinel()

export function applyManagedPaneStyles(host: PaneManagerHost): void {
  applyActivePaneStyles(host.panes.values(), host.getActivePaneId(), host.getStyleOptions())
  applyRootBackground(host.root, host.getStyleOptions())
}

export function activateManagedPane(
  host: PaneManagerHost,
  pane: ManagedPaneInternal,
  opts?: PaneActivationOptions
): void {
  const changed = host.getActivePaneId() !== pane.id
  host.setActivePaneId(pane.id)
  applyActivePaneStyles(host.panes.values(), host.getActivePaneId(), host.getStyleOptions())

  if (opts?.focus !== false) {
    if (opts?.interaction === 'hover' && host.options.withHoverFocus) {
      host.options.withHoverFocus(() => focusPanePreservingOverlays(pane))
    } else {
      focusPanePreservingOverlays(pane)
    }
  }

  if (changed) {
    host.options.onActivePaneChange?.(toPublicPane(pane), opts?.interaction)
  }
  if (
    host.options.onPaneActivation &&
    (changed ||
      opts?.interaction === 'user' ||
      (opts?.interaction === 'hover' &&
        pane.container.contains(pane.container.ownerDocument.activeElement))) &&
    host.getActivePaneId() === pane.id
  ) {
    host.options.onPaneActivation(pane.leafId, opts?.interaction, changed)
  }
}

export function createInitialManagedPane(
  host: PaneManagerHost,
  opts?: { focus?: boolean; leafId?: string }
): ManagedPane {
  const pane = host.createPaneInternal(opts?.leafId)
  applyPaneRootFillStyle(pane.container)
  host.root.appendChild(pane.container)
  openTerminal(pane, {
    ligatures: host.options.terminalLigaturesEnabled?.(),
    inlineImages: host.options.terminalInlineImagesEnabled?.()
  })
  host.setActivePaneId(pane.id)
  applyActivePaneStyles(host.panes.values(), host.getActivePaneId(), host.getStyleOptions())

  if (opts?.focus !== false) {
    focusPanePreservingOverlays(pane)
  }

  host.publishPaneCreated(pane, { placement: { kind: 'new-tab' } })
  return toPublicPane(pane)
}

export function createManagedPaneInternal(
  host: PaneManagerHost,
  leafIdHint?: string
): ManagedPaneInternal {
  const id = host.allocatePaneId()
  const leafId = host.identities.claimLeafId(leafIdHint)
  const pane = createPaneDOM(
    id,
    leafId,
    host.options,
    host.dragState,
    host.getDragCallbacks(),
    // Refocus even when already active: browser textarea focus can lag activePaneId after splits.
    (paneId, options) => {
      if (!host.isDestroyed()) {
        host.setActivePane(paneId, {
          focus: options?.focusTerminal !== false,
          interaction: 'user'
        })
      }
    },
    (paneId, event) => {
      handleManagedPaneMouseEnter(host, paneId, event)
    }
  )
  // A pane mounted behind a hidden surface defers WebGL, so its DOM blink stays focus-gated and needs no suspension.
  pane.webglAttachmentDeferred = host.isRenderingSuspended()
  pane.lastFitUsedWebgl = shouldUseTerminalWebgl(pane)
  host.panes.set(id, pane)
  host.identities.register(id, leafId)
  return pane
}

export function publishManagedPaneCreated(
  host: PaneManagerHost,
  pane: ManagedPaneInternal,
  spawnHints?: Parameters<NonNullable<PaneManagerOptions['onPaneCreated']>>[1]
): void {
  // onPaneCreated binds PTY/status identity synchronously; later leaf replacement would fork ORCA_PANE_KEY from layout state.
  host.identities.markPublished(pane.id)
  void host.options.onPaneCreated?.(toPublicPane(pane), spawnHints)
}

function handleManagedPaneMouseEnter(
  host: PaneManagerHost,
  paneId: number,
  event: MouseEvent
): void {
  const pane = host.panes.get(paneId)
  if (!pane) {
    return
  }
  const focusedPane = document.activeElement?.closest('.pane[data-pane-id]')
  if (
    shouldFollowMouseFocus({
      featureEnabled: host.getStyleOptions().focusFollowsMouse ?? false,
      activePaneId: host.getActivePaneId(),
      hoveredPaneId: paneId,
      focusInOtherPane: focusedPane != null && focusedPane !== pane.container,
      mouseButtons: event.buttons,
      windowHasFocus: document.hasFocus(),
      managerDestroyed: host.isDestroyed()
    })
  ) {
    host.setActivePane(paneId, { focus: true, interaction: 'hover' })
  }
}
