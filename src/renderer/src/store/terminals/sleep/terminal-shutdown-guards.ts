import { recordDraft, replaceTabBuckets } from '../../record-transitions/keyed-record-transitions'
import { getPendingActivationSpawnCount } from '../pty/terminal-pty-identities'
import { carryTabOwner, trackTabOwners } from '../../record-transitions/keyed-tab-row-diff'
import { terminalTabHasOwnerOutside } from '../ownership/terminal-tab-owner-index'
import {
  getTerminalNoticeLifetime,
  retireTerminalNoticeLifetime
} from '@/store/terminals/retirement/terminal-notice-lifetime'
import { releaseTerminalLayoutPtyIds } from '../hydration/terminal-session-row-hydration'
import { discardPreHandlerPtyState } from '@/components/terminal-pane/pty-transport/delivery/pty-pre-handler-buffer'
import type { RetainedTerminalWorkspace } from '../terminal-actions'
import { isRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import type {
  TerminalLayoutSnapshot,
  TerminalTab
} from '#shared/workspace-layout/terminal-tab-types'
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
import { terminalShutdownBindings } from './terminal-shutdown-state'
import { copyOnWriteRecord } from './terminal-shutdown-record'
import type { AppState, AppStoreGet, AppStoreSet } from '../../types'

type TerminalShutdownGuardController = {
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

const sameBinding = (before: TerminalTab, after: TerminalTab) =>
  before.ptyId === after.ptyId &&
  before.generation === after.generation &&
  before.createdAt === after.createdAt &&
  before.worktreeId === after.worktreeId

/** The tab's row once stopped PTYs are gone, or the same row when nothing in it changes. */
function rowAfterRelease(
  tab: TerminalTab,
  live: ReadonlySet<string>,
  replacement: string | null,
  removedCount: number
): TerminalTab {
  const ptyId = tab.ptyId && live.has(tab.ptyId) ? tab.ptyId : replacement
  const pending = getPendingActivationSpawnCount(tab.pendingActivationSpawn) - removedCount
  const pendingActivationSpawn = pending > 1 ? pending : pending === 1 || undefined
  return tab.ptyId === ptyId && tab.pendingActivationSpawn === pendingActivationSpawn
    ? tab
    : carryTabOwner(tab, { ...tab, ptyId, pendingActivationSpawn })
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
  get: AppStoreGet
  keepIdentifiers: boolean
  preserveWorkspace?: () => RetainedTerminalWorkspace | undefined
  rendererShutdownPtyIds: readonly string[]
  /** A runtime host stops the `remote:` PTYs, so the renderer counts them stopped. */
  runtimeOwnsRemotePtys: boolean
  set: AppStoreSet
  tabs: readonly TerminalTab[]
}): TerminalShutdownGuardController {
  let handlerSnapshots: PtyDataHandlerShutdownSnapshot[] = []
  let snapshots: Map<string, PtyDataHandlerShutdownSnapshot> | undefined
  let partialRendererStopSettled = false
  const owns = preserveWorkspace ? trackTabOwners(tabs, sameBinding) : () => true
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

  const settleGuards = (
    stoppedPtyIds: ReadonlySet<string>,
    clearStoppedTabBindings = false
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
          if (!hasCommittedPtyShutdownSettlement(ptyId)) {
            delete suppressedPtyExitIds[ptyId]
          }
        }
      }
      if (!clearStoppedTabBindings) {
        return { pendingPtyShutdownIds, suppressedPtyExitIds }
      }
      const ptyIdsByTabId = { ...state.ptyIdsByTabId }
      for (const tab of tabs) {
        ptyIdsByTabId[tab.id] = (state.ptyIdsByTabId[tab.id] ?? []).filter(
          (ptyId) => !stoppedPtyIds.has(ptyId) || (notices && !captured(ptyId))
        )
      }
      return { ptyIdsByTabId, pendingPtyShutdownIds, suppressedPtyExitIds }
    })
  }

  const rollbackShutdown = (): void => {
    if (handlerSnapshots.length > 0) {
      restorePtyDataHandlersAfterFailedShutdown(handlerSnapshots)
    }
    settleGuards(new Set())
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

  const stopRendererPtys = async () => {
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
    const confirmed =
      preserve || !notices ? stoppedPtyIds : stoppedPtyIds.filter((id) => captured(id))
    noteCommittedPtyShutdownSettlements(confirmed, owner)
    settleGuards(stopped, !preserve)
    // A host sleep can also report stops this window never guarded.
    settleExits([...new Set([...exitGuardPtyIds, ...stoppedPtyIds])])
  }

  const captured = (id: string, current = getTerminalNoticeLifetime(id)) =>
    !snapshots?.get(id)?.reused &&
    (!current || current === notices?.get(id) || (!notices?.get(id) && current.reattached))
  const lifetime = notices ? { captured } : undefined

  /** Ends each stopped PTY's notices and restart plans. One that a newer process took over leaves `stopped`. */
  const retireStoppedPtys = (state: AppState, stopped: Set<string>, replaced: boolean) => {
    const suppressed = recordDraft(state.suppressedPtyExitIds)
    const restarts = recordDraft(state.pendingPaneAccountRestarts)
    const prompts = recordDraft(state.codexRestartNoticeByPtyId)
    for (const id of stopped) {
      const current = getTerminalNoticeLifetime(id)
      if (!captured(id, current)) {
        // A fresh process must handle its own exit even if the old one never arrived.
        consumeCommittedPtyShutdownExit(id)
        suppressed.delete(id)
        stopped.delete(id)
      } else if (!replaced) {
        restarts.delete(id)
        prompts.delete(id)
        discardPreHandlerPtyState(id)
        if (current) {
          retireTerminalNoticeLifetime(current)
        }
      }
    }
    return {
      suppressedPtyExitIds: suppressed.finish(),
      pendingPaneAccountRestarts: restarts.finish(),
      codexRestartNoticeByPtyId: prompts.finish()
    }
  }

  /** Takes the stopped PTYs out of the tab rows, PTY lists, layouts and relay slots. */
  const unbindStoppedPtys = (state: AppState, stopped: ReadonlySet<string>, replaced: boolean) => {
    const ptys: [string, string[] | null][] = []
    const layouts: [string, TerminalLayoutSnapshot][] = []
    const relays = recordDraft(state.lastKnownRelayPtyIdByTabId)
    const updates = new Map<TerminalTab, TerminalTab>()
    const rows = state.tabsByWorktree[worktreeId]
    const rowsById = Map.groupBy(rows ?? [], (tab) => tab.id)
    for (const id of new Set(tabs.map((tab) => tab.id))) {
      const group = rowsById.get(id)
      const owned = group?.every(owns)
      // Clear captured rows independently of shared maps that now belong to a successor.
      const successorOwnsMaps =
        terminalTabHasOwnerOutside(state.tabsByWorktree, id, worktreeId) || (replaced && !owned)
      const bound = successorOwnsMaps ? [] : (state.ptyIdsByTabId[id] ?? [])
      const kept = bound.filter((pty) => !stopped.has(pty))
      const removedCount = bound.length - kept.length
      const newestKept = kept.at(-1) ?? null
      if (!successorOwnsMaps) {
        const layout = state.terminalLayoutsByTabId[id]
        const nextLayout = layout && releaseTerminalLayoutPtyIds(layout, stopped)
        if (nextLayout && nextLayout !== layout) {
          layouts.push([id, nextLayout])
        }
        const relay = relays.get(id)
        if (relay && stopped.has(relay)) {
          if (newestKept) {
            relays.set(id, newestKept)
          } else {
            relays.delete(id)
          }
        }
      }
      if (removedCount > 0) {
        ptys.push([id, group ? kept : null])
      }
      const replacement = owned
        ? newestKept
        : (kept.findLast((pty) => notices?.has(pty) && captured(pty)) ?? null)
      const live = new Set(kept)
      for (const tab of group ?? []) {
        const lostPty = removedCount > 0 || Boolean(tab.ptyId && stopped.has(tab.ptyId))
        if (owns(tab) && lostPty) {
          const next = rowAfterRelease(tab, live, replacement, removedCount)
          if (next !== tab) {
            updates.set(tab, next)
          }
        }
      }
    }
    const nextRows = updates.size ? rows?.map((tab) => updates.get(tab) ?? tab) : undefined
    const tabsByWorktree = nextRows
      ? replaceTabBuckets(state.tabsByWorktree, [[worktreeId, nextRows]])
      : state.tabsByWorktree
    return {
      ...terminalShutdownBindings(state, tabsByWorktree, ptys, layouts),
      lastKnownRelayPtyIdByTabId: relays.finish()
    }
  }

  /** Runs once the last guard on the stopped PTYs is gone, so a concurrent sleep never loses its bindings. */
  const releaseShared = (stopped: Set<string>) => {
    const replaced = preserveWorkspace?.() === 'replaced'
    const state = get()
    // First: it drops the PTYs a newer process took over, which must stay bound.
    const retired = retireStoppedPtys(state, stopped, replaced)
    set({ ...unbindStoppedPtys(state, stopped, replaced), ...retired })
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
      if (notices) {
        snapshots = new Map(handlerSnapshots.map((item) => [item.ptyId, item]))
      }
    },
    wasPartialRendererStopSettled: () => partialRendererStopSettled
  }
}
