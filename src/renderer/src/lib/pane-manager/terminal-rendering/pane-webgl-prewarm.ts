import type { ManagedPaneInternal } from '../pane-manager-types'
import { clearPaneWebglContextLossForRetry, reattachWebglIfNeeded } from './pane-webgl-reattach'
import { isPaneAwaitingWebglAddon, shouldUseTerminalWebgl } from './pane-webgl-renderer'
import { restoreDomRendererIfMissing } from './terminal-hidden-dom-renderer'
import { subscribeTerminalWebglAddonSettled } from './terminal-webgl-addon-loader'
import { setWebglPaneSuspended } from './terminal-webgl-hidden-canvas-release'
import {
  reserveHiddenWebglPrewarm,
  type PrewarmCandidate,
  type PrewarmManager
} from './terminal-webgl-hidden-retention'

export type SchedulePanePrewarm = (tabId: string, manager: PrewarmManager) => () => void

function deferPrewarm(pane: ManagedPaneInternal): void {
  pane.webglAttachmentDeferred = true
  setWebglPaneSuspended(pane.terminal, true)
}

function tryPrewarm(pane: ManagedPaneInternal): boolean {
  if (pane.webglAttachFailedSinceRecovery || !clearPaneWebglContextLossForRetry(pane)) {
    return false
  }
  pane.webglAttachmentDeferred = false
  setWebglPaneSuspended(pane.terminal, false)
  reattachWebglIfNeeded(pane)
  if (pane.webglAddon || isPaneAwaitingWebglAddon(pane)) {
    return true
  }
  deferPrewarm(pane)
  return false
}

function prewarmHiddenPaneRendering(managers: PrewarmManager[]): boolean {
  const active: PrewarmCandidate[] = []
  const siblings: PrewarmCandidate[] = []
  for (const owner of managers) {
    const activeId = owner.getActivePane()?.id
    owner.forEachInternalPane((pane) => {
      if (pane.webglAddon) {
        setWebglPaneSuspended(pane.terminal, false)
        return
      }
      // Lazy construction can fail after its original reservation.
      if (pane.webglAttachFailedSinceRecovery && !pane.webglAttachmentDeferred) {
        deferPrewarm(pane)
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
  reserveHiddenWebglPrewarm(candidates, tryPrewarm)
  return candidates.some(
    ({ pane }) => !pane.webglAttachmentDeferred && isPaneAwaitingWebglAddon(pane)
  )
}

// Collect all group effects in this commit before spending the worktree's spare slots.
export function createWorktreePanePrewarm(focusedTabId: string | null): SchedulePanePrewarm {
  const managers = new Map<string, PrewarmManager>()
  let scheduled = false
  let unsubscribe: (() => void) | undefined
  const flush = (): void => {
    scheduled = false
    const ordered: PrewarmManager[] = []
    for (const [tabId, manager] of managers) {
      if (tabId === focusedTabId) {
        ordered.unshift(manager)
      } else {
        ordered.push(manager)
      }
    }
    if (prewarmHiddenPaneRendering(ordered)) {
      unsubscribe ??= subscribeTerminalWebglAddonSettled(() => {
        unsubscribe = undefined
        flush()
      })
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
        unsubscribe?.()
        unsubscribe = undefined
      }
    }
  }
}
