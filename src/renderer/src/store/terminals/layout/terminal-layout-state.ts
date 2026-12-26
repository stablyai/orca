import { replaceRecordEntries } from '@/store/record-transitions/keyed-record-transitions'
import { clearPendingFrameDrawnFollow } from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-follow-intent'
import { getTerminalTabOwnerWorktreeId } from '../ownership/terminal-tab-owner-index'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { terminalLayoutEqual } from '../../../../../shared/workspace-layout/terminal-topology/terminal-layout-equality'
import {
  normalizeTerminalLayoutPtyOwnership,
  resolveTerminalLayoutPtyOwnershipTransfers
} from '../../../../../shared/workspace-layout/terminal-topology/terminal-layout-pty-ownership'
import type { TerminalSlice } from '../terminal-state'
import {
  resolvePrimaryLayoutPtyId,
  uniquePtyIds,
  withTerminalTabPtyIds
} from '../pty/terminal-pty-identities'
import { transferNormalizedTerminalLayoutPtyOwnership } from '../hydration/workspace-terminal-hydration-patch'
import { recordChatPaneInLayoutOwner } from './terminal-chat-pane-layout-owner'
import type { AppStoreGet, AppStoreSet } from '../../types'

export function createTerminalLayoutActions(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<
  TerminalSlice,
  | 'replaceTerminalLayoutPanePtyId'
  | 'setTabPaneExpanded'
  | 'setTabCanExpandPane'
  | 'setTabLayout'
  | 'setTabLocalOnlyScrollback'
  | 'syncPaneDetachPtyOwnership'
> {
  return {
    // Ordinary-park scrollback stays local, outside remote projection; resolveLeafScrollbackBuffers reads WorkspaceSessionState.localOnlyScrollbackByTabId.
    setTabLocalOnlyScrollback: (tabId, buffersByLeafId) => {
      set((s) => {
        const current = s.localOnlyScrollbackByTabId ?? {}
        if (!buffersByLeafId || Object.keys(buffersByLeafId).length === 0) {
          if (!(tabId in current)) {
            return s
          }
          const next = { ...current }
          delete next[tabId]
          return { localOnlyScrollbackByTabId: next }
        }
        return { localOnlyScrollbackByTabId: { ...current, [tabId]: buffersByLeafId } }
      })
    },
    replaceTerminalLayoutPanePtyId: (tabId, leafId, ptyId) => {
      set((s) => {
        const layout = s.terminalLayoutsByTabId[tabId]
        if (!layout || layout.ptyIdsByLeafId?.[leafId] === ptyId) {
          return s
        }
        return {
          terminalLayoutsByTabId: replaceRecordEntries<
            TerminalSlice['terminalLayoutsByTabId'][string]
          >(s.terminalLayoutsByTabId, [
            [
              tabId,
              {
                ...layout,
                ptyIdsByLeafId: { ...layout.ptyIdsByLeafId, [leafId]: ptyId }
              }
            ]
          ])
        }
      })
    },
    // Why: pane mount/unmount re-asserts the same booleans; false is stored as absence so unmounting a closed tab adds no key.
    setTabPaneExpanded: (tabId, expanded) => {
      set((s) =>
        (s.expandedPaneByTabId[tabId] ?? false) === expanded
          ? s
          : {
              expandedPaneByTabId: replaceRecordEntries<boolean>(s.expandedPaneByTabId, [
                [tabId, expanded || null]
              ])
            }
      )
    },
    setTabCanExpandPane: (tabId, canExpand) => {
      set((s) =>
        (s.canExpandPaneByTabId[tabId] ?? false) === canExpand
          ? s
          : {
              canExpandPaneByTabId: replaceRecordEntries<boolean>(s.canExpandPaneByTabId, [
                [tabId, canExpand || null]
              ])
            }
      )
    },
    setTabLayout: (tabId, layout) => {
      let ownershipTransfers: ReturnType<typeof resolveTerminalLayoutPtyOwnershipTransfers> = []
      const before = get().terminalLayoutsByTabId[tabId]
      set((s) => {
        if (!layout) {
          if (!(tabId in s.terminalLayoutsByTabId)) {
            return s
          }
          return {
            terminalLayoutsByTabId: replaceRecordEntries<
              TerminalSlice['terminalLayoutsByTabId'][string]
            >(s.terminalLayoutsByTabId, [[tabId, null]])
          }
        }
        const normalized = normalizeTerminalLayoutPtyOwnership(layout)
        // Resolved before the bailout: normalization can transfer pane ownership even when the stored snapshot is untouched.
        if (normalized.changed) {
          ownershipTransfers = resolveTerminalLayoutPtyOwnershipTransfers(
            layout,
            normalized.snapshot
          )
        }
        // Why: pane-title churn re-persists structurally identical snapshots; bailing keeps every pane selector asleep.
        const existing = s.terminalLayoutsByTabId[tabId]
        if (existing && terminalLayoutEqual(existing, normalized.snapshot)) {
          return s
        }
        return {
          terminalLayoutsByTabId: replaceRecordEntries<
            TerminalSlice['terminalLayoutsByTabId'][string]
          >(s.terminalLayoutsByTabId, [[tabId, normalized.snapshot]])
        }
      })
      transferNormalizedTerminalLayoutPtyOwnership(get(), tabId, ownershipTransfers)
      const after = get().terminalLayoutsByTabId[tabId]
      if (before && after && before.activeLeafId !== after.activeLeafId) {
        const worktreeId = getTerminalTabOwnerWorktreeId(get().tabsByWorktree, tabId)
        if (worktreeId) {
          clearPendingFrameDrawnFollow(worktreeId)
        }
      }
      // The chat pane the window picks reaches main as a command, not by its save.
      if (layout) {
        recordChatPaneInLayoutOwner(get(), tabId, before, after)
      }
    },
    syncPaneDetachPtyOwnership: ({
      detachedLeafId,
      detachedPtyId,
      sourceLayout,
      sourceTabId,
      targetTabId
    }) => {
      const sourcePaneKey = makePaneKey(sourceTabId, detachedLeafId)
      const targetPaneKey = makePaneKey(targetTabId, detachedLeafId)
      set((s) => {
        const layoutSourcePtyIds = uniquePtyIds(Object.values(sourceLayout.ptyIdsByLeafId ?? {}))
        const existingSourcePtyIds = (s.ptyIdsByTabId[sourceTabId] ?? []).filter(
          (ptyId) => ptyId !== detachedPtyId
        )
        const sourcePtyIds =
          layoutSourcePtyIds.length > 0 ? layoutSourcePtyIds : existingSourcePtyIds
        const sourcePrimaryPtyId =
          resolvePrimaryLayoutPtyId(sourceLayout) ?? sourcePtyIds[0] ?? null
        const ptyReplacements: [string, string[]][] = [[sourceTabId, sourcePtyIds]]
        if (detachedPtyId) {
          ptyReplacements.push([
            targetTabId,
            uniquePtyIds([
              ...(targetTabId === sourceTabId
                ? sourcePtyIds
                : (s.ptyIdsByTabId[targetTabId] ?? [])),
              detachedPtyId
            ])
          ])
        }
        const relayReplacements: [string, string | null][] = [
          [sourceTabId, sourcePrimaryPtyId || null]
        ]
        if (detachedPtyId) {
          relayReplacements.push([targetTabId, detachedPtyId])
        }
        // Why: pane-to-tab detach moves a live PTY without spawning or exiting, so transfer identity without activity bumps.
        const nextTabsByWorktree = withTerminalTabPtyIds(s.tabsByWorktree, [
          { tabId: sourceTabId, ptyId: sourcePrimaryPtyId },
          ...(detachedPtyId ? [{ tabId: targetTabId, ptyId: detachedPtyId }] : [])
        ])
        return {
          ptyIdsByTabId: replaceRecordEntries(s.ptyIdsByTabId, ptyReplacements),
          lastKnownRelayPtyIdByTabId: replaceRecordEntries(
            s.lastKnownRelayPtyIdByTabId,
            relayReplacements
          ),
          ...(nextTabsByWorktree !== s.tabsByWorktree ? { tabsByWorktree: nextTabsByWorktree } : {})
        }
      })
      // Why: detach keeps the process and its pane key alive, so move resume/status authority to the new surface before the source closes.
      get().transferAgentPaneAuthority({
        fromPaneKey: sourcePaneKey,
        toPaneKey: targetPaneKey,
        ptyId: detachedPtyId
      })
    }
  }
}
