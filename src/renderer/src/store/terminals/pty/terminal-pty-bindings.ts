import {
  replaceTabBuckets,
  replaceRecordEntries
} from '@/store/record-transitions/keyed-record-transitions'
import { getFirstTerminalTabOwnerWorktreeId } from '../ownership/terminal-tab-owner-index'
import { isRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import { isTerminalTabPresent } from '../retirement/terminal-tab-retirement'
import {
  consumePendingActivationSpawn,
  getPendingActivationSpawnCount
} from './terminal-pty-identities'
import { carryPtyRecords, findReplacedPtyId } from './terminal-pty-handle-rotation'
import { omitUnverifiedPtyLossTabIds } from './terminal-unverified-pty-loss'
import {
  clearWorktreeSleepIntent,
  forgetTabStoppedBySleep
} from '@/lib/workspace/sleep/worktree-sleep-intent'
import { omitDisownedPtyIds } from './terminal-disowned-pty-sources'
import type { TerminalSlice } from '../terminal-state'
import type { AppStoreGet, AppStoreSet } from '../../types'

export function createTerminalPtyBindingActions(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<TerminalSlice, 'updateTabPtyId'> {
  return {
    updateTabPtyId: (tabId, ptyId, replacedPtyId) => {
      // Why: final guard preventing a late caller from recreating retired tab maps (async spawn owners still do their own provider teardown).
      if (!isTerminalTabPresent(get(), tabId)) {
        return
      }
      let worktreeId: string | null = null
      let wasActivationSpawn = false
      let wasAlreadyBound = false
      const isRemoteRuntimeMirror = isRemoteRuntimePtyId(ptyId)
      set((s) => {
        const existingPtyIds = s.ptyIdsByTabId[tabId] ?? []
        wasAlreadyBound = !replacedPtyId && existingPtyIds.includes(ptyId)
        const replacementPtyId = findReplacedPtyId(existingPtyIds, ptyId, replacedPtyId)
        const nextPtyIds =
          replacementPtyId && existingPtyIds.includes(replacementPtyId)
            ? [...new Set(existingPtyIds.map((id) => (id === replacementPtyId ? ptyId : id)))]
            : existingPtyIds.includes(ptyId)
              ? existingPtyIds
              : [...existingPtyIds, ptyId]
        // Provider handle rotation stays atomic across tab, pane and per-handle records.
        const carriedRecords = carryPtyRecords(
          s,
          tabId,
          ptyId,
          replacementPtyId,
          Boolean(replacedPtyId && replacedPtyId === replacementPtyId)
        )
        let nextTabsByWorktree = s.tabsByWorktree
        const ownerId = getFirstTerminalTabOwnerWorktreeId(s.tabsByWorktree, tabId)
        for (const wId of ownerId ? [ownerId] : []) {
          const tabs = s.tabsByWorktree[wId] ?? []
          const index = tabs.findIndex((t) => t.id === tabId)
          if (index === -1) {
            continue
          }
          worktreeId = wId
          const tab = tabs[index]
          if (getPendingActivationSpawnCount(tab.pendingActivationSpawn) > 0) {
            wasActivationSpawn = true
          }
          // Why: consume one suppression per split-pane activation callback.
          const { pendingActivationSpawn: _unused, restoredFromSession: _restored, ...rest } = tab
          void _unused
          void _restored
          // Keep legacy single-pane tab.ptyId fallback stable; later split spawns must not redirect remount/close to another PTY.
          const currentTabPtyId = tab.ptyId === replacementPtyId ? ptyId : tab.ptyId
          const nextTabPtyId = currentTabPtyId ?? nextPtyIds[0] ?? null
          const nextPendingActivationSpawn = consumePendingActivationSpawn(
            tab.pendingActivationSpawn
          )
          if (tab.pendingActivationSpawn || tab.ptyId !== nextTabPtyId) {
            const nextTabs = [...tabs]
            nextTabs[index] = {
              ...rest,
              ...(nextPendingActivationSpawn
                ? { pendingActivationSpawn: nextPendingActivationSpawn }
                : {}),
              ptyId: nextTabPtyId
            }
            nextTabsByWorktree = replaceTabBuckets(s.tabsByWorktree, [[wId, nextTabs]])
          }
          break
        }
        // Why: the first active PTY changes sorting, except activation-spawn side effects.
        const isFirstPty = existingPtyIds.length === 0
        const isActiveWorktree = worktreeId != null && s.activeWorktreeId === worktreeId
        const shouldBumpSortEpoch = isFirstPty && isActiveWorktree && !wasActivationSpawn
        const nextUnverifiedPtyLossTabIds = s.unverifiedPtyLossTabIds[tabId]
          ? omitUnverifiedPtyLossTabIds(s.unverifiedPtyLossTabIds, [tabId])
          : s.unverifiedPtyLossTabIds
        // Redeployed relays reuse IDs; rebinding must retire stale disownership for the old incarnation.
        const nextDisownedPtyIds = omitDisownedPtyIds(
          s.disownedPtyIds,
          replacementPtyId ? [ptyId, replacementPtyId] : [ptyId]
        )
        return {
          ...(nextTabsByWorktree !== s.tabsByWorktree
            ? {
                tabsByWorktree: nextTabsByWorktree
              }
            : {}),
          ...(nextPtyIds !== existingPtyIds || !(tabId in s.ptyIdsByTabId)
            ? {
                ptyIdsByTabId: replaceRecordEntries(s.ptyIdsByTabId, [[tabId, nextPtyIds]])
              }
            : {}),
          ...(s.lastKnownRelayPtyIdByTabId[tabId] !== ptyId
            ? {
                lastKnownRelayPtyIdByTabId: replaceRecordEntries(s.lastKnownRelayPtyIdByTabId, [
                  [tabId, ptyId]
                ])
              }
            : {}),
          ...(nextUnverifiedPtyLossTabIds !== s.unverifiedPtyLossTabIds
            ? { unverifiedPtyLossTabIds: nextUnverifiedPtyLossTabIds }
            : {}),
          ...(nextDisownedPtyIds !== s.disownedPtyIds
            ? { disownedPtyIds: nextDisownedPtyIds }
            : {}),
          ...carriedRecords,
          ...(shouldBumpSortEpoch ? { sortEpoch: s.sortEpoch + 1 } : {})
        }
      })
      // Why: a bound PTY means the workspace is awake by any route (CLI, automation, client wake), not only activation.
      clearWorktreeSleepIntent(worktreeId)
      forgetTabStoppedBySleep(tabId)
      // Why: activation spawns come from clicking a worktree, not work in it — skip the lastActivityAt stamp and sortEpoch bump; other spawn reasons still bump.
      // A remount reattaching its own live PTY (e.g. a hidden prewarm) is not new work either.
      if (worktreeId && !wasActivationSpawn && !wasAlreadyBound && !isRemoteRuntimeMirror) {
        get().bumpWorktreeActivity(worktreeId)
      }
    }
  }
}
