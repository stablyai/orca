import {
  getFirstTerminalTab,
  terminalTabHasOwnerOutside
} from '../ownership/terminal-tab-owner-index'
import { releaseTerminalLayoutPtyIds } from '../hydration/terminal-session-row-hydration'
import { discardPreHandlerPtyState } from '@/components/terminal-pane/pty-transport/delivery/pty-pre-handler-buffer'
import type { RetainedTerminalWorkspace } from '../terminal-actions'
import { isRemoteRuntimePtyId } from '../../../../../shared/remote-runtime/remote-runtime-pty-id'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import '@/components/terminal-pane/pty-transport/delivery/pty-dispatcher'
import {
  restorePtyDataHandlersAfterFailedShutdown,
  unregisterPtyDataHandlers,
  type PtyDataHandlerShutdownSnapshot
} from '@/components/terminal-pane/pty-transport/shutdown/pty-shutdown-data-suspension'

import { disposeParkedTerminalWatchersForPtyIds } from '@/components/terminal-pane/parking/output-watchers/terminal-parked-watcher-registry'
import {
  clearCommittedPtyShutdownSettlements,
  hasCommittedPtyShutdownSettlement,
  markCommittedPtyShutdowns,
  noteCommittedPtyShutdownSettlements,
  settleDeferredPtyShutdownExits
} from '@/components/terminal-pane/pty-transport/shutdown/pty-shutdown-exit-deferral'
import type { TerminalStoreGet, TerminalStoreSet } from '../terminal-state'
import { copyOnWriteRecord } from './terminal-shutdown-record'

export type TerminalShutdownGuardController = {
  commitHandlerSnapshots: () => void
  markShutdownPending: () => void
  rollbackShutdown: () => void
  settlePartialRendererStop: (
    stoppedPtyIds: readonly string[],
    preserve?: RetainedTerminalWorkspace
  ) => void
  stopRendererPtys: () => Promise<{
    stoppedPtyIds: string[]
    failure?: PromiseRejectedResult
  }>
  unregisterHandlers: () => void
  wasPartialRendererStopSettled: () => boolean
}

export function createTerminalShutdownGuardController({
  worktreeId,
  exitGuardPtyIds,
  get,
  keepIdentifiers,
  rendererShutdownPtyIds,
  runtimeOwnsRemotePtys,
  set,
  tabs
}: {
  worktreeId: string
  exitGuardPtyIds: readonly string[]
  get: TerminalStoreGet
  keepIdentifiers: boolean
  rendererShutdownPtyIds: readonly string[]
  /** A runtime host stops the `remote:` PTYs, so the renderer counts them stopped. */
  runtimeOwnsRemotePtys: boolean
  set: TerminalStoreSet
  tabs: readonly TerminalTab[]
}): TerminalShutdownGuardController {
  let handlerSnapshots: PtyDataHandlerShutdownSnapshot[] = []
  let partialRendererStopSettled = false

  const markShutdownPending = (): void => {
    // Already-exited workspaces have no guard IDs; skip spreads that would churn both map identities.
    if (exitGuardPtyIds.length === 0) {
      return
    }
    set((state) => {
      const pendingPtyShutdownIds = { ...state.pendingPtyShutdownIds }
      // Why copy-on-write: re-guarding an already-suppressed pty writes the same `true`.
      const suppressedPtyExitIds = copyOnWriteRecord(state.suppressedPtyExitIds)
      for (const ptyId of exitGuardPtyIds) {
        pendingPtyShutdownIds[ptyId] = (pendingPtyShutdownIds[ptyId] ?? 0) + 1
        if (state.suppressedPtyExitIds[ptyId] !== true) {
          suppressedPtyExitIds.set(ptyId, true)
        }
      }
      return { suppressedPtyExitIds: suppressedPtyExitIds.read(), pendingPtyShutdownIds }
    })
  }

  const settleGuards = (
    stoppedPtyIds: ReadonlySet<string>,
    preserve?: RetainedTerminalWorkspace
  ): void => {
    set((state) => {
      const pendingPtyShutdownIds = { ...state.pendingPtyShutdownIds }
      const suppressedPtyExitIds = { ...state.suppressedPtyExitIds }
      for (const ptyId of exitGuardPtyIds) {
        const remainingOwners = (pendingPtyShutdownIds[ptyId] ?? 0) - 1
        if (remainingOwners > 0) {
          pendingPtyShutdownIds[ptyId] = remainingOwners
        } else {
          delete pendingPtyShutdownIds[ptyId]
          if (!stoppedPtyIds.has(ptyId)) {
            delete suppressedPtyExitIds[ptyId]
          }
        }
      }
      if (preserve) {
        return { pendingPtyShutdownIds, suppressedPtyExitIds }
      }
      const ptyIdsByTabId = { ...state.ptyIdsByTabId }
      for (const tab of tabs) {
        ptyIdsByTabId[tab.id] = (state.ptyIdsByTabId[tab.id] ?? []).filter(
          (ptyId) => !stoppedPtyIds.has(ptyId)
        )
      }
      return { ptyIdsByTabId, pendingPtyShutdownIds, suppressedPtyExitIds }
    })
  }

  const rollbackShutdown = (): void => {
    if (handlerSnapshots.length > 0) {
      restorePtyDataHandlersAfterFailedShutdown(handlerSnapshots)
    }
    set((state) => {
      const suppressedPtyExitIds = { ...state.suppressedPtyExitIds }
      const pendingPtyShutdownIds = { ...state.pendingPtyShutdownIds }
      for (const ptyId of exitGuardPtyIds) {
        const remainingOwners = (pendingPtyShutdownIds[ptyId] ?? 0) - 1
        if (remainingOwners > 0) {
          pendingPtyShutdownIds[ptyId] = remainingOwners
        } else {
          delete pendingPtyShutdownIds[ptyId]
          if (!hasCommittedPtyShutdownSettlement(ptyId)) {
            delete suppressedPtyExitIds[ptyId]
          }
        }
      }
      return { suppressedPtyExitIds, pendingPtyShutdownIds }
    })
    const settledPtyIds = exitGuardPtyIds.filter((ptyId) => !get().isPtyShutdownPending(ptyId))
    const committedPtyIds = settledPtyIds.filter(hasCommittedPtyShutdownSettlement)
    const rolledBackPtyIds = settledPtyIds.filter(
      (ptyId) => !hasCommittedPtyShutdownSettlement(ptyId)
    )
    markCommittedPtyShutdowns(committedPtyIds)
    settleDeferredPtyShutdownExits(committedPtyIds, 'committed')
    settleDeferredPtyShutdownExits(rolledBackPtyIds, 'rolled-back')
    clearCommittedPtyShutdownSettlements(settledPtyIds)
  }

  const stopRendererPtys = async (): Promise<{
    stoppedPtyIds: string[]
    failure?: PromiseRejectedResult
  }> => {
    const localPtyIds = rendererShutdownPtyIds.filter((ptyId) => !isRemoteRuntimePtyId(ptyId))
    const results = await Promise.allSettled(
      localPtyIds.map((ptyId) => window.api.pty.kill(ptyId, { keepHistory: keepIdentifiers }))
    )
    const stoppedPtyIds = [
      ...(runtimeOwnsRemotePtys
        ? rendererShutdownPtyIds.filter((ptyId) => isRemoteRuntimePtyId(ptyId))
        : []),
      ...localPtyIds.filter((_, index) => {
        const result = results[index]
        return result?.status === 'fulfilled' && result.value !== false
      })
    ]
    disposeParkedTerminalWatchersForPtyIds(stoppedPtyIds)
    return {
      stoppedPtyIds,
      failure: results.find(
        (result): result is PromiseRejectedResult => result.status === 'rejected'
      )
    }
  }

  const settlePartialRendererStop = (
    stoppedPtyIds: readonly string[],
    preserve?: RetainedTerminalWorkspace
  ): void => {
    partialRendererStopSettled = true
    const stopped = new Set(stoppedPtyIds)
    const stoppedSnapshots = handlerSnapshots.filter((snapshot) => stopped.has(snapshot.ptyId))
    const failedSnapshots = handlerSnapshots.filter((snapshot) => !stopped.has(snapshot.ptyId))
    for (const snapshot of stoppedSnapshots) {
      snapshot.commit?.()
    }
    restorePtyDataHandlersAfterFailedShutdown(failedSnapshots)
    noteCommittedPtyShutdownSettlements(stoppedPtyIds)
    if (preserve === 'shared') {
      for (const id of stopped) {
        discardPreHandlerPtyState(id)
      }
    }
    settleGuards(stopped, preserve)
    if (preserve === 'shared') {
      // A concurrent shutdown still owns both the tab and its layout until it settles.
      const released = new Set(stoppedPtyIds.filter((id) => !get().isPtyShutdownPending(id)))
      releaseStoppedPtys(get, worktreeId, tabs, released)
    }
    const failedPtyIds = exitGuardPtyIds.filter((ptyId) => !stopped.has(ptyId))
    markCommittedPtyShutdowns(stoppedPtyIds)
    settleDeferredPtyShutdownExits(stoppedPtyIds, 'committed')
    settleDeferredPtyShutdownExits(failedPtyIds, 'rolled-back')
    clearCommittedPtyShutdownSettlements(exitGuardPtyIds)
  }

  return {
    commitHandlerSnapshots: () => {
      for (const snapshot of handlerSnapshots) {
        snapshot.commit?.()
      }
      noteCommittedPtyShutdownSettlements(exitGuardPtyIds)
    },
    markShutdownPending,
    rollbackShutdown,
    settlePartialRendererStop,
    stopRendererPtys,
    unregisterHandlers: () => {
      handlerSnapshots = unregisterPtyDataHandlers([...rendererShutdownPtyIds]) ?? []
    },
    wasPartialRendererStopSettled: () => partialRendererStopSettled
  }
}

// A second host appeared while the old PTYs stopped. Retire only the old connections.
function releaseStoppedPtys(
  get: TerminalStoreGet,
  worktreeId: string,
  original: readonly TerminalTab[],
  stopped: ReadonlySet<string>
): void {
  for (const { id } of original) {
    const state = get()
    if (terminalTabHasOwnerOutside(state.tabsByWorktree, id, worktreeId)) {
      continue
    }
    const ids = new Set(state.ptyIdsByTabId[id])
    const anchor = getFirstTerminalTab(state.tabsByWorktree, id)?.ptyId
    if (anchor) {
      ids.add(anchor)
    }
    for (const ptyId of ids) {
      if (stopped.has(ptyId)) {
        state.clearTabPtyId(id, ptyId, { skipActivityBump: true })
      }
    }
    const layout = get().terminalLayoutsByTabId[id]
    if (layout) {
      const released = releaseTerminalLayoutPtyIds(layout, stopped)
      if (released !== layout) {
        state.setTabLayout(id, released)
      }
    }
  }
}
