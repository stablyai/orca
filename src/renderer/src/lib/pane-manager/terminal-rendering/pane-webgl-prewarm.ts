import type { ManagedPaneInternal } from '../pane-manager-types'
import { clearPaneWebglContextLossForRetry } from './pane-webgl-reattach'
import {
  attachWebgl,
  isPaneAwaitingWebglAddon,
  shouldUseTerminalWebgl
} from './pane-webgl-renderer'
import { restoreDomRendererIfMissing } from './terminal-hidden-dom-renderer'
import { subscribeTerminalWebglAddonSettled } from './terminal-webgl-addon-loader'
import { setWebglPaneSuspended } from './terminal-webgl-hidden-canvas-release'
import {
  releasePendingWebglPrewarm,
  reserveHiddenWebglPrewarm,
  type PrewarmCandidate,
  type PrewarmManager
} from './terminal-webgl-hidden-retention'

export type SchedulePanePrewarm = (tabId: string, manager: PrewarmManager) => () => void

function tryPrewarm(pane: ManagedPaneInternal, transferSlot?: () => boolean): boolean {
  if (
    pane.webglAttachFailedSinceRecovery ||
    !clearPaneWebglContextLossForRetry(pane) ||
    (transferSlot && !transferSlot())
  ) {
    return false
  }
  // Only this reservation can attach. Titles, fits and rebuilds stay deferred while hidden.
  setWebglPaneSuspended(pane.terminal, false)
  attachWebgl(pane, 'prewarm')
  if (pane.webglAddon || isPaneAwaitingWebglAddon(pane)) {
    return true
  }
  setWebglPaneSuspended(pane.terminal, true)
  return false
}

function prewarmHiddenPaneRendering(
  managers: PrewarmManager[],
  lease: symbol,
  focusedPending: boolean
): boolean {
  let pending = false
  const active: PrewarmCandidate[] = []
  const siblings: PrewarmCandidate[] = []
  for (const owner of managers) {
    const activeId = owner.getActivePane()?.id
    owner.forEachInternalPane((pane) => {
      if (pane.webglAddon) {
        setWebglPaneSuspended(pane.terminal, false)
        return
      }
      if (isPaneAwaitingWebglAddon(pane)) {
        pending = true
        return
      }
      // Lazy construction can fail after its original reservation.
      if (pane.webglAttachFailedSinceRecovery) {
        setWebglPaneSuspended(pane.terminal, true)
      }
      if (!pane.gpuRenderingEnabled || !shouldUseTerminalWebgl(pane)) {
        restoreDomRendererIfMissing(pane.terminal)
      } else if (pane.webglAttachmentDeferred) {
        const candidates = pane.id === activeId ? active : siblings
        candidates.push({ owner, pane })
      }
    })
  }
  const candidates = [...active, ...siblings]
  reserveHiddenWebglPrewarm(candidates, tryPrewarm, lease, focusedPending, managers)
  return pending || candidates.some(({ pane }) => isPaneAwaitingWebglAddon(pane))
}

// Collect all group effects in this commit before spending the worktree's spare slots.
export function createWorktreePanePrewarm(
  focusedTabId: string | null,
  onFocusedReady?: () => void
): SchedulePanePrewarm {
  const managers = new Map<string, PrewarmManager>()
  const lease = Symbol()
  let scheduled = false
  let unsubscribe: (() => void) | undefined
  const flush = (): void => {
    scheduled = false
    if (!managers.size) {
      return
    }
    const ordered: PrewarmManager[] = []
    for (const [tabId, manager] of managers) {
      if (tabId === focusedTabId) {
        ordered.unshift(manager)
      } else {
        ordered.push(manager)
      }
    }
    const focusedPending = focusedTabId !== null && !managers.has(focusedTabId)
    if (prewarmHiddenPaneRendering(ordered, lease, focusedPending)) {
      unsubscribe ??= subscribeTerminalWebglAddonSettled(() => {
        unsubscribe = undefined
        flush()
      })
    } else if (!focusedPending) {
      onFocusedReady?.()
    }
  }
  return (tabId, manager) => {
    managers.set(tabId, manager)
    if (!scheduled) {
      scheduled = true
      queueMicrotask(flush)
    }
    return () => {
      managers.delete(tabId)
      if (managers.size === 0) {
        releasePendingWebglPrewarm(lease)
        unsubscribe?.()
        unsubscribe = undefined
      }
    }
  }
}
