import { isPaneAwaitingWebglAddon } from './pane-webgl-pending'
import type { ManagedPaneInternal } from '../pane-manager-types'
import { clearPaneWebglContextLossForRetry } from './pane-webgl-reattach'
import { attachWebgl, isPaneWebglContextLost, shouldUseTerminalWebgl } from './pane-webgl-renderer'
import {
  getAttachedTerminalRenderer,
  restoreDomRendererIfMissing
} from './terminal-hidden-dom-renderer'
import { subscribeTerminalWebglAddonSettled } from './terminal-webgl-addon-loader'
import {
  isTerminalWebglBackingReleased,
  setWebglPaneSuspended
} from './terminal-webgl-hidden-canvas-release'
import { subscribeStaggeredWebglRestore } from './terminal-webgl-staggered-restore'
import {
  releasePendingWebglPrewarm,
  reserveHiddenWebglPrewarm,
  type PrewarmCandidate,
  type PrewarmFocus,
  type PrewarmManager
} from './terminal-webgl-hidden-retention'

export type SchedulePanePrewarm = (tabId: string, manager: PrewarmManager) => () => void

// A retained DOM frame can be the only coherent frame until DEC 2026 closes.
const temporaryDomRenderers = new WeakSet<object>()

export function clearDomPrewarmOwnership(pane: ManagedPaneInternal): boolean {
  const renderer = getAttachedTerminalRenderer(pane.terminal)
  return renderer !== null && temporaryDomRenderers.delete(renderer)
}

function hasLiveRenderer(pane: ManagedPaneInternal): boolean {
  const renderer = getAttachedTerminalRenderer(pane.terminal)
  if (!renderer || isPaneAwaitingWebglAddon(pane)) {
    return false
  }
  const addon = pane.webglAddon
  if (!addon) {
    return renderer._gl === undefined
  }
  return (
    '_renderer' in addon &&
    addon._renderer === renderer &&
    typeof renderer._gl?.isContextLost === 'function' &&
    !pane.webglDisabledAfterContextLoss &&
    !isPaneWebglContextLost(pane)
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
  focus: PrewarmFocus,
  hovered: boolean
): boolean {
  const active: PrewarmCandidate[] = []
  const siblings: PrewarmCandidate[] = []
  const warmSiblings: PrewarmCandidate[] = []
  for (const owner of managers) {
    const activeId = owner.getActivePane()?.id
    owner.forEachInternalPane((pane) => {
      if (pane.webglAddon) {
        if (!hasLiveRenderer(pane)) {
          return
        }
        setWebglPaneSuspended(pane.terminal, false)
        if (owner !== focus) {
          warmSiblings.push({ owner, pane })
        }
        return
      }
      if (isPaneAwaitingWebglAddon(pane)) {
        return
      }
      // Lazy construction can fail after its original reservation.
      if (pane.webglAttachFailedSinceRecovery) {
        setWebglPaneSuspended(pane.terminal, true)
        return
      }
      if (
        pane.webglAttachmentDeferred &&
        pane.gpuRenderingEnabled &&
        shouldUseTerminalWebgl(pane, { allowProbe: false, unknownFallback: true })
      ) {
        const renderer = getAttachedTerminalRenderer(pane.terminal)
        if (renderer && !temporaryDomRenderers.has(renderer)) {
          return
        }
        const candidates = pane.id === activeId ? active : siblings
        candidates.push({ owner, pane })
      }
    })
  }
  // Focus can evict a warm sibling. Give it one last turn if the slot stays free.
  const candidates = [...active, ...siblings, ...warmSiblings]
  reserveHiddenWebglPrewarm(candidates, tryPrewarm, lease, focus, managers, hovered)
  // Evicting a split can detach DOM leaves that never competed for a WebGL slot.
  let pending = false
  for (const owner of managers) {
    owner.forEachInternalPane((pane) => {
      if (isPaneAwaitingWebglAddon(pane)) {
        pending = true
      } else if (!pane.webglAddon) {
        const renderer = restoreDomRendererIfMissing(pane.terminal)
        if (renderer) {
          temporaryDomRenderers.add(renderer)
        }
      }
    })
  }
  return pending
}

// Collect all group effects in this commit before spending the worktree's spare slots.
export function createWorktreePanePrewarm(
  focusedTabId: string | null,
  readiness?: {
    targetTabIds: ReadonlySet<string>
    isHovered: () => boolean
    onFocusedReady: (stillReady: () => boolean) => void
  }
): SchedulePanePrewarm {
  const managers = new Map<string, PrewarmManager>()
  const lease = Symbol()
  let scheduled = false
  let cancelAddonWait: (() => void) | undefined
  let cancelRestoreWait: (() => void) | undefined
  const getFocus = (): PrewarmFocus =>
    focusedTabId === null ? null : (managers.get(focusedTabId) ?? 'pending')
  const isReady = (): boolean => {
    if (scheduled || cancelAddonWait || !readiness?.targetTabIds.size) {
      return false
    }
    cancelRestoreWait?.()
    cancelRestoreWait = undefined
    // A real tab can evict any speculative pane between the flush and the idle callback.
    for (const tabId of readiness.targetTabIds) {
      const manager = managers.get(tabId)
      if (!manager) {
        return false
      }
      const activeId = manager.getActivePane()?.id
      let hasActivePane = false
      let healthy = true
      manager.forEachInternalPane((pane) => {
        hasActivePane ||= pane.id === activeId
        healthy &&= hasLiveRenderer(pane)
        if (healthy && isTerminalWebglBackingReleased(pane.terminal)) {
          // Wait only on the first missing backing because each restore rechecks the worktree.
          healthy = false
          cancelRestoreWait = subscribeStaggeredWebglRestore(pane.terminal, notifyIfReady)
        }
      })
      if (!hasActivePane || !healthy) {
        return false
      }
    }
    return true
  }
  const notifyIfReady = (): void => {
    if (isReady()) {
      readiness?.onFocusedReady(isReady)
    }
  }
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
    if (prewarmHiddenPaneRendering(ordered, lease, getFocus(), readiness?.isHovered() === true)) {
      cancelAddonWait ??= subscribeTerminalWebglAddonSettled(() => {
        cancelAddonWait = undefined
        flush()
      })
    } else {
      notifyIfReady()
    }
  }
  return (tabId, manager) => {
    managers.set(tabId, manager)
    if (!scheduled) {
      scheduled = true
      queueMicrotask(flush)
    }
    return () => {
      cancelRestoreWait?.()
      cancelRestoreWait = undefined
      managers.delete(tabId)
      if (managers.size === 0) {
        releasePendingWebglPrewarm(lease)
        cancelAddonWait?.()
        cancelAddonWait = undefined
      }
    }
  }
}
