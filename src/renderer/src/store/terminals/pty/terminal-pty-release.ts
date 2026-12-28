import {
  replaceTabBuckets,
  replaceRecordEntries
} from '@/store/record-transitions/keyed-record-transitions'
import { getFirstTerminalTabOwnerWorktreeId } from '../ownership/terminal-tab-owner-index'
import { isRemoteRuntimePtyId } from '../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { hasWorktreeSleepIntent } from '@/lib/workspace/sleep/worktree-sleep-intent'
import {
  consumePendingActivationSpawn,
  getPendingActivationSpawnCount
} from './terminal-pty-identities'
import type { TerminalSlice } from '../terminal-state'
import type { AppStoreGet, AppStoreSet } from '../../types'

export function createTerminalPtyReleaseActions(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<TerminalSlice, 'clearTabPtyId'> {
  return {
    clearTabPtyId: (tabId, ptyId, options) => {
      if (ptyId && get().pendingPtyShutdownIds[ptyId]) {
        // Why: an owner exit can arrive before its post-stop inventory; keep the renderer binding retryable until verification commits.
        return
      }
      const preserveSharedPtyState = options?.preserveSharedPtyState === true
      const skipActivityBump = preserveSharedPtyState || options?.skipActivityBump === true
      let worktreeId: string | null = null
      let wasActivationSpawn = false
      let isRemoteRuntimeMirror = isRemoteRuntimePtyId(ptyId)
      set((s) => {
        const existingPtyIds = s.ptyIdsByTabId[tabId] ?? []
        const remainingPtyIds = ptyId ? existingPtyIds.filter((id) => id !== ptyId) : []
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
          if (!ptyId) {
            isRemoteRuntimeMirror =
              existingPtyIds.length > 0 && existingPtyIds.every((id) => isRemoteRuntimePtyId(id))
          }
          // Why: consume pendingActivationSpawn on real activation clears, but keep it when clearing a stale wake-hint id — its fallback spawn still needs the suppression.
          const { pendingActivationSpawn: _unused, ...rest } = tab
          void _unused
          // Why: binding pins tab.ptyId to the tab's first live PTY; closing a split must not move it (a tab change forces a whole save).
          const nextTabPtyId =
            tab.ptyId && remainingPtyIds.includes(tab.ptyId)
              ? tab.ptyId
              : (remainingPtyIds.at(-1) ?? null)
          const shouldRetainActivationSpawn =
            wasActivationSpawn && ptyId != null && !existingPtyIds.includes(ptyId)
          const nextPendingActivationSpawn = shouldRetainActivationSpawn
            ? tab.pendingActivationSpawn
            : consumePendingActivationSpawn(tab.pendingActivationSpawn)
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
        // Repo purge can retire the tab before exit; a missing owner must not regain bindings.
        const nextPtyIdsByTabId = replaceRecordEntries(s.ptyIdsByTabId, [
          [tabId, worktreeId ? remainingPtyIds : null]
        ])
        const nextPendingPaneAccountRestarts = preserveSharedPtyState
          ? s.pendingPaneAccountRestarts
          : { ...s.pendingPaneAccountRestarts }
        const nextCodexRestartNoticeByPtyId = preserveSharedPtyState
          ? s.codexRestartNoticeByPtyId
          : { ...s.codexRestartNoticeByPtyId }
        if (!preserveSharedPtyState) {
          if (ptyId) {
            delete nextPendingPaneAccountRestarts[ptyId]
            delete nextCodexRestartNoticeByPtyId[ptyId]
          } else {
            for (const currentPtyId of s.ptyIdsByTabId[tabId] ?? []) {
              delete nextPendingPaneAccountRestarts[currentPtyId]
              delete nextCodexRestartNoticeByPtyId[currentPtyId]
            }
          }
        }
        // Why: an explicit exit drops the dead relay ID; bulk clears retain it for relay grace.
        const relayReplacements: [string, string | null][] = []
        if (ptyId && s.lastKnownRelayPtyIdByTabId[tabId] === ptyId) {
          // If last-bound relay slot exits, promote a survivor or later bulk relay clearing makes orphan sweep delete the still-live split tab (#9911).
          relayReplacements.push([tabId, remainingPtyIds.at(-1) || null])
        }
        return {
          ...(nextTabsByWorktree !== s.tabsByWorktree
            ? {
                tabsByWorktree: nextTabsByWorktree
              }
            : {}),
          ptyIdsByTabId: nextPtyIdsByTabId,
          ...(ptyId && s.deferredSshSessionIdsByTabId?.[tabId] === ptyId
            ? {
                deferredSshSessionIdsByTabId: replaceRecordEntries<string>(
                  s.deferredSshSessionIdsByTabId,
                  [[tabId, null]]
                )
              }
            : {}),
          lastKnownRelayPtyIdByTabId: replaceRecordEntries(
            s.lastKnownRelayPtyIdByTabId,
            relayReplacements
          ),
          ...(nextPendingPaneAccountRestarts !== s.pendingPaneAccountRestarts
            ? { pendingPaneAccountRestarts: nextPendingPaneAccountRestarts }
            : {}),
          ...(nextCodexRestartNoticeByPtyId !== s.codexRestartNoticeByPtyId
            ? { codexRestartNoticeByPtyId: nextCodexRestartNoticeByPtyId }
            : {})
        }
      })
      // Bump activity on PTY exit, but skip intentional shutdowns (suppressed exits), shared-owner unbinds, and click-driven pane unmounts (pendingActivationSpawn).
      if (
        worktreeId &&
        !skipActivityBump &&
        !wasActivationSpawn &&
        !isRemoteRuntimeMirror &&
        !hasWorktreeSleepIntent(worktreeId) &&
        !(ptyId && get().suppressedPtyExitIds[ptyId])
      ) {
        get().bumpWorktreeActivity(worktreeId)
      }
    }
  }
}
