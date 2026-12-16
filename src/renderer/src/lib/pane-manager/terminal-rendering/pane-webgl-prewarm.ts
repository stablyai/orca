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
  type PrewarmFocus,
  type PrewarmManager
} from './terminal-webgl-hidden-retention'

export type SchedulePanePrewarm = (tabId: string, manager: PrewarmManager) => () => void

export function shouldPrewarmDomRenderer(pane: ManagedPaneInternal): boolean {
  return (
    !pane.gpuRenderingEnabled ||
    pane.webglAttachFailedSinceRecovery ||
    !shouldUseTerminalWebgl(pane)
  )
}

function tryPrewarm(pane: ManagedPaneInternal, transferSlot?: () => boolean): boolean {
  if (
    pane.webglAddon ||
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
  focus: PrewarmFocus
): boolean {
  let pending = false
  const active: PrewarmCandidate[] = []
  const siblings: PrewarmCandidate[] = []
  const warmSiblings: PrewarmCandidate[] = []
  for (const owner of managers) {
    const activeId = owner.getActivePane()?.id
    owner.forEachInternalPane((pane) => {
      if (pane.webglAddon) {
        setWebglPaneSuspended(pane.terminal, false)
        if (owner !== focus) {
          warmSiblings.push({ owner, pane })
        }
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
      if (shouldPrewarmDomRenderer(pane)) {
        restoreDomRendererIfMissing(pane.terminal)
      } else if (pane.webglAttachmentDeferred) {
        const candidates = pane.id === activeId ? active : siblings
        candidates.push({ owner, pane })
      }
    })
  }
  // Focus can evict a warm sibling. Give it one last turn if the slot stays free.
  const candidates = [...active, ...siblings, ...warmSiblings]
  reserveHiddenWebglPrewarm(candidates, tryPrewarm, lease, focus, managers)
  // A synchronous attach failure can switch auto to DOM after focus evicts a sibling.
  for (const { pane } of candidates) {
    if (isPaneAwaitingWebglAddon(pane)) {
      pending = true
    } else if (!pane.webglAddon && shouldPrewarmDomRenderer(pane)) {
      restoreDomRendererIfMissing(pane.terminal)
    }
  }
  return pending
}

// Collect all group effects in this commit before spending the worktree's spare slots.
export function createWorktreePanePrewarm(
  focusedTabId: string | null,
  onFocusedReady?: (stillReady: () => boolean) => void
): SchedulePanePrewarm {
  const managers = new Map<string, PrewarmManager>()
  const lease = Symbol()
  let scheduled = false
  let cancelAddonWait: (() => void) | undefined
  const getFocus = (): PrewarmFocus =>
    focusedTabId === null ? null : (managers.get(focusedTabId) ?? 'pending')
  const isReady = (): boolean =>
    !scheduled && !cancelAddonWait && managers.size > 0 && getFocus() !== 'pending'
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
    if (prewarmHiddenPaneRendering(ordered, lease, getFocus())) {
      cancelAddonWait ??= subscribeTerminalWebglAddonSettled(() => {
        cancelAddonWait = undefined
        flush()
      })
    } else if (isReady()) {
      onFocusedReady?.(isReady)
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
        cancelAddonWait?.()
        cancelAddonWait = undefined
      }
    }
  }
}
