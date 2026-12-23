import { trackTabOwner } from '../../record-transitions/keyed-tab-row-diff'
import {
  getFirstTerminalTab,
  terminalTabHasOwnerOutside
} from '../ownership/terminal-tab-owner-index'
import {
  getTerminalNoticeLifetime,
  retireTerminalNoticeLifetime
} from '@/components/terminal-pane/provider-notices/terminal-notice-lifetime'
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
  consumeCommittedPtyShutdownExit,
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
  settlePartialRendererStop: (ids: readonly string[], preserve?: boolean) => void
  stopRendererPtys: () => Promise<{
    stoppedPtyIds: string[]
    failure?: PromiseRejectedResult
  }>
  unregisterHandlers: () => void
  wasPartialRendererStopSettled: () => boolean
}

function sameBinding(before: TerminalTab, after: TerminalTab): boolean {
  return (
    before.ptyId === after.ptyId &&
    before.generation === after.generation &&
    before.createdAt === after.createdAt &&
    before.worktreeId === after.worktreeId
  )
}

export function createTerminalShutdownGuardController({
  worktreeId,
  exitGuardPtyIds,
  get,
  keepIdentifiers,
  preserveWorkspace,
  rendererShutdownPtyIds,
  runtimeOwnsRemotePtys,
  set,
  tabs
}: {
  worktreeId: string
  exitGuardPtyIds: readonly string[]
  get: TerminalStoreGet
  keepIdentifiers: boolean
  preserveWorkspace?: () => RetainedTerminalWorkspace | undefined
  rendererShutdownPtyIds: readonly string[]
  /** A runtime host stops the `remote:` PTYs, so the renderer counts them stopped. */
  runtimeOwnsRemotePtys: boolean
  set: TerminalStoreSet
  tabs: readonly TerminalTab[]
}): TerminalShutdownGuardController {
  let handlerSnapshots: PtyDataHandlerShutdownSnapshot[] = []
  let partialRendererStopSettled = false
  const owners = preserveWorkspace ? tabs.map((tab) => trackTabOwner(tab, sameBinding)) : undefined
  const notices =
    keepIdentifiers || preserveWorkspace || exitGuardPtyIds.some(get().isPtyShutdownPending)
      ? new Map(exitGuardPtyIds.map((id) => [id, getTerminalNoticeLifetime(id)]))
      : undefined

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

  const settleGuards = (stoppedPtyIds: ReadonlySet<string>, keepBindings: boolean): void => {
    set((state) => {
      const pendingPtyShutdownIds = { ...state.pendingPtyShutdownIds }
      const suppressedPtyExitIds = { ...state.suppressedPtyExitIds }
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
      if (keepBindings) {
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
    settleGuards(new Set(), true)
    settleExits()
  }

  const settleExits = (ids: readonly string[] = exitGuardPtyIds): void => {
    const settledPtyIds = ids.filter((ptyId) => !get().isPtyShutdownPending(ptyId))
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

  const settlePartialRendererStop = (stoppedPtyIds: readonly string[], preserve = false) => {
    partialRendererStopSettled = true
    const stopped = new Set(stoppedPtyIds)
    const stoppedSnapshots = handlerSnapshots.filter((snapshot) => stopped.has(snapshot.ptyId))
    const failedSnapshots = handlerSnapshots.filter((snapshot) => !stopped.has(snapshot.ptyId))
    for (const snapshot of stoppedSnapshots) {
      snapshot.commit?.()
    }
    restorePtyDataHandlersAfterFailedShutdown(failedSnapshots)
    // A concurrent sleep can roll back after this confirmed stop. Release on the last guard.
    const owner = preserve ? { captured, release: releaseShared } : lifetime
    noteCommittedPtyShutdownSettlements(stoppedPtyIds, owner)
    settleGuards(stopped, preserve)
    // A host sleep can also report stops this window never guarded.
    settleExits([...new Set([...exitGuardPtyIds, ...stoppedPtyIds])])
  }

  const captured = (id: string, current = getTerminalNoticeLifetime(id)) =>
    !current || current === notices?.get(id)
  const lifetime = notices ? { captured } : undefined

  const releaseShared = (stopped: Set<string>) => {
    const replaced = preserveWorkspace?.() === 'replaced'
    for (const id of stopped) {
      const current = getTerminalNoticeLifetime(id)
      if (!captured(id, current)) {
        // A fresh process must handle its own exit even if the old one never arrived.
        consumeCommittedPtyShutdownExit(id)
        get().consumeSuppressedPtyExit(id)
        stopped.delete(id)
      } else if (!replaced) {
        discardPreHandlerPtyState(id)
        if (current) {
          retireTerminalNoticeLifetime(current)
        }
      }
    }
    const options = { skipActivityBump: true, preserveSharedPtyState: replaced }
    for (const [index, { id }] of tabs.entries()) {
      const state = get()
      if (terminalTabHasOwnerOutside(state.tabsByWorktree, id, worktreeId)) {
        continue
      }
      const current = getFirstTerminalTab(state.tabsByWorktree, id)
      if (replaced && (!current || !owners?.[index](current))) {
        continue
      }
      const ids = new Set(state.ptyIdsByTabId[id])
      if (current?.ptyId) {
        ids.add(current.ptyId)
      }
      for (const ptyId of ids) {
        if (stopped.has(ptyId)) {
          state.clearTabPtyId(id, ptyId, options)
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

  return {
    commitHandlerSnapshots: () => {
      for (const snapshot of handlerSnapshots) {
        snapshot.commit?.()
      }
      noteCommittedPtyShutdownSettlements(exitGuardPtyIds, { captured, keepIdentifiers })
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
