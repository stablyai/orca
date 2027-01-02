import { useAppStore } from '@/store/index'
import { closeTerminalTab } from '@/components/terminal/tab-lifecycle/terminal-tab-actions'
import { detachTerminalLayoutLeaf } from '@/lib/terminal/layout/terminal-layout-leaf-detach'
import { closeMountedTerminalLeaf } from '@/components/terminal-pane/layout/close/mounted-terminal-leaf-close-registry'
import { collapseParkedTerminalLeaf } from '@/components/terminal-pane/parking/output-watchers/parked-terminal-leaf-collapse'
import {
  capturedPanesByTabId,
  disposeParkedTerminalWatcherForTabPty,
  disposeParkedTerminalWatchersForPtyIds
} from '@/components/terminal-pane/parking/output-watchers/terminal-parked-watcher-registry'
import {
  getTerminalNoticeLifetime,
  retireTerminalNoticeLifetime
} from '@/store/terminals/retirement/terminal-notice-lifetime'
import { releaseTerminalScrollIntentKey } from '@/lib/pane-manager/terminal-scroll/terminal-scroll-intent-key-store'
import { sendLayoutCommandToOwner } from '@/runtime/workspace-layout/commands/layout-owner-command'
import { commitTerminalSurfaceClose } from '@/store/terminals/retirement/terminal-surface-close-intent'
import { startTerminalTabProviderRetirement } from '@/store/terminals/retirement/terminal-tab-close-providers'
import { getTerminalPtyOwnershipIdentity } from '@/store/terminals/retirement/terminal-tab-retirement'
import {
  createTerminalPtyOwnershipIndex,
  type TerminalPtyOwnershipIndex
} from '@/store/terminals/retirement/terminal-pty-ownership-index'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import type { TerminalLayoutSnapshot } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import { collectLayoutLeafIdsInOrder } from '../../../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import type { AiVaultOriginalPaneTarget } from './ai-vault-original-pane'

export function collectTerminalTabLeafIds(layout: TerminalLayoutSnapshot | undefined): Set<string> {
  return new Set([
    ...(layout?.root ? collectLayoutLeafIdsInOrder(layout.root) : []),
    ...Object.keys(layout?.ptyIdsByLeafId ?? {})
  ])
}

/** Closes one pane of a split, on screen or not, and leaves its siblings running. */
export function closeTerminalSplitPane(pane: AiVaultOriginalPaneTarget): void {
  if (!closeMountedTerminalLeaf(pane.tabId, pane.leafId)) {
    closeUnmountedTerminalSplitPane(pane, createTerminalPtyOwnershipIndex(useAppStore.getState()))
  }
}

export function closeUnmountedTerminalSplitPane(
  pane: AiVaultOriginalPaneTarget,
  ownershipIndex: TerminalPtyOwnershipIndex
): boolean {
  const state = useAppStore.getState()
  const layout = state.terminalLayoutsByTabId[pane.tabId]
  const detached = detachTerminalLayoutLeaf(layout, pane.leafId)
  if (!detached) {
    const tabLeafIds = collectTerminalTabLeafIds(layout)
    if (tabLeafIds.size === 1 && tabLeafIds.has(pane.leafId)) {
      closeTerminalTab(pane.tabId, {
        reason: 'user',
        force: true,
        skipRunningProcessConfirm: true
      })
      ownershipIndex.retireTab(pane.tabId)
      return true
    }
    return false
  }
  const ptyId = layout?.ptyIdsByLeafId?.[pane.leafId] ?? null
  const worktreeId = ownershipIndex.getTabWorktreeId(pane.tabId)
  let identity: string | null = null
  let hasExactPtyInSameTab = false
  let hasExactPtyOwnerOutsidePane = false
  let hasOwnerOutsidePane = false
  if (ptyId) {
    identity = getTerminalPtyOwnershipIdentity(state, ptyId, worktreeId)
    hasExactPtyInSameTab = ownershipIndex.hasExactPtyInSameTabOutsideLeaf(
      ptyId,
      pane.tabId,
      pane.leafId
    )
    hasExactPtyOwnerOutsidePane = ownershipIndex.hasExactPtyOwnerOutsidePane(
      ptyId,
      pane.tabId,
      pane.leafId
    )
    hasOwnerOutsidePane = ownershipIndex.hasOwnerOutsidePane(identity, pane.tabId, pane.leafId)
    if (!hasOwnerOutsidePane) {
      const retirementPlan = ownershipIndex.buildPaneRetirementPlan(
        state,
        pane.tabId,
        ptyId,
        identity
      )
      const watcherPtyIds = new Set([
        ptyId,
        ...retirementPlan.localOrSshPtyIds,
        ...retirementPlan.runtimeTerminals.map((terminal) => terminal.ptyId)
      ])
      const unownedExactWatcherPtyIds: string[] = []
      for (const candidatePtyId of watcherPtyIds) {
        const hasExactOwner =
          candidatePtyId === ptyId
            ? hasExactPtyOwnerOutsidePane
            : ownershipIndex.hasExactPtyOwnerOutsidePane(candidatePtyId, pane.tabId, pane.leafId)
        if (!hasExactOwner) {
          unownedExactWatcherPtyIds.push(candidatePtyId)
        }
      }
      if (unownedExactWatcherPtyIds.length > 0) {
        disposeParkedTerminalWatchersForPtyIds(unownedExactWatcherPtyIds)
      }
      if (!hasExactPtyInSameTab && hasExactPtyOwnerOutsidePane) {
        disposeParkedTerminalWatcherForTabPty(pane.tabId, ptyId)
      }
      if (
        retirementPlan.localOrSshPtyIds.length > 0 ||
        retirementPlan.runtimeTerminals.length > 0
      ) {
        state.suppressPtyExit(ptyId)
        startTerminalTabProviderRetirement({
          localPtyTeardownOwnedExternally: false,
          remoteCloseOwnedByHost: false,
          retirementPlan,
          state,
          tabId: pane.tabId
        })
      }
      for (const retiringPtyId of unownedExactWatcherPtyIds) {
        if (state.pendingPtyShutdownIds?.[retiringPtyId]) {
          continue
        }
        const lifetime = getTerminalNoticeLifetime(retiringPtyId)
        if (lifetime) {
          retireTerminalNoticeLifetime(lifetime)
        }
      }
    } else {
      if (!hasExactPtyInSameTab) {
        disposeParkedTerminalWatcherForTabPty(pane.tabId, ptyId)
      }
      // Why: exact-spelled notice state outlives the last raw-alias owner when survivors only hold a scoped spelling.
      if (!hasExactPtyOwnerOutsidePane && !state.pendingPtyShutdownIds?.[ptyId]) {
        const lifetime = getTerminalNoticeLifetime(ptyId)
        if (lifetime) {
          retireTerminalNoticeLifetime(lifetime)
        }
      }
    }
  }
  const captured = capturedPanesByTabId.get(pane.tabId)
  if (captured) {
    const capturedPane = captured.panes.find((candidate) => candidate.leafId === pane.leafId)
    if (capturedPane?.noticeLifetime) {
      const capturedLifetime = capturedPane.noticeLifetime
      delete capturedPane.noticeLifetime
      if (!capturedLifetime.retired && !state.pendingPtyShutdownIds?.[capturedLifetime.ptyId]) {
        const capturedHasExactOwner =
          capturedLifetime.ptyId === ptyId
            ? hasExactPtyOwnerOutsidePane
            : ownershipIndex.hasExactPtyOwnerOutsidePane(
                capturedLifetime.ptyId,
                pane.tabId,
                pane.leafId
              )
        if (!capturedHasExactOwner) {
          retireTerminalNoticeLifetime(capturedLifetime)
        }
      }
    }
    if (capturedPane) {
      const remainingPanes = captured.panes.filter((candidate) => candidate.leafId !== pane.leafId)
      if (remainingPanes.length > 0) {
        capturedPanesByTabId.set(pane.tabId, {
          worktreeId: captured.worktreeId,
          panes: remainingPanes
        })
      } else {
        capturedPanesByTabId.delete(pane.tabId)
      }
    }
  }
  const sentToLayoutOwner = sendLayoutCommandToOwner(
    pane.worktreeId,
    { type: 'closePane', tabId: pane.tabId, leafId: pane.leafId },
    {
      apply: () => {},
      asToday: () =>
        commitTerminalSurfaceClose(
          pane.worktreeId,
          { kind: 'pane', tabId: pane.tabId, leafId: pane.leafId },
          'user'
        ),
      refused: () => {}
    }
  )
  if (!sentToLayoutOwner) {
    commitTerminalSurfaceClose(
      pane.worktreeId,
      { kind: 'pane', tabId: pane.tabId, leafId: pane.leafId },
      'user'
    )
  }
  const paneKey = makePaneKey(pane.tabId, pane.leafId)
  state.setCacheTimerStartedAt(paneKey, null)
  state.retireAgentPaneAuthority(paneKey)
  collapseParkedTerminalLeaf(pane.tabId, pane.leafId, ptyId ?? undefined)
  releaseTerminalScrollIntentKey(pane.leafId)
  if (ptyId && !hasExactPtyInSameTab) {
    if (hasExactPtyOwnerOutsidePane) {
      state.clearTabPtyId(pane.tabId, ptyId, { preserveSharedPtyState: true })
    } else if (hasOwnerOutsidePane) {
      state.clearTabPtyId(pane.tabId, ptyId, { skipActivityBump: true })
    } else {
      state.clearTabPtyId(pane.tabId, ptyId)
    }
  }
  if (identity) {
    ownershipIndex.retireLeaf(useAppStore.getState(), pane.tabId, pane.leafId, identity, ptyId)
  }
  return true
}
