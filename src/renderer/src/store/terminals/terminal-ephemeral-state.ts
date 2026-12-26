import { chatPaneKeySessionId } from '../../../../shared/agent-session/view/chat-pane-address'
import { recordTerminalInputActivity } from '@/lib/terminal/input/terminal-input-activity-coalescing'
import type { StoreApi } from 'zustand'
import type { AppState, AppStoreGet, AppStoreSet } from '../types'
import { ensureKeyedStoreSync } from '../keyed-subscriptions/keyed-store-sync'
import { recordKeyedTerminalInput } from '../keyed-subscriptions/terminal-input-activity-store'
import { getClaudeHookRestStartedAt, type PromptCacheTimerEntry } from './prompt-cache-timer'
import type { TerminalSlice } from './terminal-state'

export function createTerminalEphemeralActions(
  set: AppStoreSet,
  get: AppStoreGet,
  _isClaudeAgent?: (title: string) => boolean,
  api?: Pick<StoreApi<AppState>, 'getState' | 'subscribe'>
): Pick<
  TerminalSlice,
  | 'markDefaultTerminalTabsApplied'
  | 'setHydrationSucceeded'
  | 'setRecentQuickCommandForGroup'
  | 'claimAutomaticAgentResume'
  | 'seedNativeChatLaunchPrompt'
  | 'markNativeChatLaunchPromptFailed'
  | 'clearNativeChatLaunchPrompt'
  | 'seedNativeChatLaunchDraft'
  | 'markNativeChatLaunchDraftAdopted'
  | 'resolveNativeChatLaunchDraft'
  | 'clearNativeChatLaunchDraft'
  | 'recordTerminalInput'
  | 'setCacheTimerStartedAt'
  | 'seedCacheTimersForIdleTabs'
  | 'setDeferredSshReconnectTargets'
  | 'removeDeferredSshReconnectTarget'
  | 'removeDeferredSshSessionId'
> {
  if (api) {
    ensureKeyedStoreSync(api)
  }
  return {
    markDefaultTerminalTabsApplied: (worktreeId) =>
      set((s) => {
        if (s.defaultTerminalTabsAppliedByWorktreeId[worktreeId]) {
          return s
        }
        return {
          defaultTerminalTabsAppliedByWorktreeId: {
            ...s.defaultTerminalTabsAppliedByWorktreeId,
            [worktreeId]: true
          }
        }
      }),
    setHydrationSucceeded: (value) => {
      set({ hydrationSucceeded: value })
    },
    setRecentQuickCommandForGroup: (groupId, quickCommandId) => {
      set((s) => ({
        recentQuickCommandIdByGroup: {
          ...s.recentQuickCommandIdByGroup,
          [groupId]: quickCommandId
        }
      }))
    },
    claimAutomaticAgentResume: (tabId, claim) => {
      set((s) => ({
        automaticAgentResumeClaimsByTabId: {
          ...s.automaticAgentResumeClaimsByTabId,
          [tabId]: claim
        }
      }))
    },
    seedNativeChatLaunchPrompt: (prompt) => {
      set((s) => ({
        nativeChatLaunchPromptByTabId: {
          ...s.nativeChatLaunchPromptByTabId,
          [prompt.tabId]: prompt
        }
      }))
    },
    markNativeChatLaunchPromptFailed: (tabId) => {
      set((s) => {
        const current = s.nativeChatLaunchPromptByTabId[tabId]
        if (!current || current.failed) {
          return s
        }
        return {
          nativeChatLaunchPromptByTabId: {
            ...s.nativeChatLaunchPromptByTabId,
            [tabId]: { ...current, failed: true }
          }
        }
      })
    },
    clearNativeChatLaunchPrompt: (tabId) => {
      set((s) => {
        if (!s.nativeChatLaunchPromptByTabId[tabId]) {
          return s
        }
        const next = { ...s.nativeChatLaunchPromptByTabId }
        delete next[tabId]
        return { nativeChatLaunchPromptByTabId: next }
      })
    },
    seedNativeChatLaunchDraft: (draft) => {
      set((s) => ({
        nativeChatLaunchDraftByTabId: {
          ...s.nativeChatLaunchDraftByTabId,
          [draft.tabId]: draft
        }
      }))
    },
    markNativeChatLaunchDraftAdopted: (tabId) => {
      set((s) => {
        const current = s.nativeChatLaunchDraftByTabId[tabId]
        if (!current || current.adopted) {
          return s
        }
        return {
          nativeChatLaunchDraftByTabId: {
            ...s.nativeChatLaunchDraftByTabId,
            [tabId]: { ...current, adopted: true }
          }
        }
      })
    },
    resolveNativeChatLaunchDraft: (tabId, resolution) => {
      set((s) => {
        const current = s.nativeChatLaunchDraftByTabId[tabId]
        if (
          !current ||
          current.resolved ||
          current.createdAt !== resolution.createdAt ||
          current.text !== resolution.text
        ) {
          return s
        }
        return {
          nativeChatLaunchDraftByTabId: {
            ...s.nativeChatLaunchDraftByTabId,
            [tabId]: { ...current, resolved: true }
          }
        }
      })
    },
    clearNativeChatLaunchDraft: (tabId) => {
      set((s) => {
        if (!s.nativeChatLaunchDraftByTabId[tabId]) {
          return s
        }
        const next = { ...s.nativeChatLaunchDraftByTabId }
        delete next[tabId]
        return { nativeChatLaunchDraftByTabId: next }
      })
    },
    recordTerminalInput: (paneKey, timestamp = Date.now()) => {
      if (!paneKey || !Number.isFinite(timestamp)) {
        return
      }
      if (api) {
        // Store per-pane input timestamps in the keyed input store so typing wakes zero global store subscribers.
        recordKeyedTerminalInput(api, paneKey, timestamp)
        return
      }
      recordTerminalInputActivity({
        paneKey,
        timestamp,
        // Publish first pane input synchronously so automation takeover observes undefined→timestamp across launch.
        forceWrite: get().lastTerminalInputAtByPaneKey[paneKey] === undefined,
        commit: {
          insert: (key, at) =>
            set((s) => ({
              lastTerminalInputAtByPaneKey: { ...s.lastTerminalInputAtByPaneKey, [key]: at }
            })),
          refreshExisting: (entries) =>
            set((s) => {
              let next: Record<string, number> | null = null
              for (const [key, at] of entries) {
                // Why: teardown (close pane/tab/worktree purge) deletes keys; a late flush must not resurrect them.
                const current = s.lastTerminalInputAtByPaneKey[key]
                if (current === undefined || current >= at) {
                  continue
                }
                next ??= { ...s.lastTerminalInputAtByPaneKey }
                next[key] = at
              }
              return next ? { lastTerminalInputAtByPaneKey: next } : s
            })
        }
      })
    },
    setCacheTimerStartedAt: (key, ts) => {
      set((s) => {
        if (ts === null) {
          if (!(key in s.cacheTimerByKey)) {
            return s
          }
          const next = { ...s.cacheTimerByKey }
          delete next[key]
          return { cacheTimerByKey: next }
        }
        // Why: redundant writes on repeated working/idle transitions wake every subscriber's selector.
        if (s.cacheTimerByKey[key] === ts) {
          return s
        }
        return { cacheTimerByKey: { ...s.cacheTimerByKey, [key]: ts } }
      })
    },
    seedCacheTimersForIdleTabs: () => {
      // Seed only panes with hook evidence of a finished Claude lead turn, never bare idle titles.
      const s = get()
      const updates: Record<string, PromptCacheTimerEntry> = {}
      for (const [paneKey, entry] of s.agentStatusByPaneKey.entries()) {
        if (
          chatPaneKeySessionId(paneKey) !== null ||
          typeof s.cacheTimerByKey[paneKey] === 'number'
        ) {
          continue
        }
        const restStartedAt = getClaudeHookRestStartedAt(entry)
        if (restStartedAt !== null) {
          updates[paneKey] = restStartedAt
        }
      }
      if (Object.keys(updates).length > 0) {
        set((state) => ({
          cacheTimerByKey: { ...state.cacheTimerByKey, ...updates }
        }))
      }
    },
    setDeferredSshReconnectTargets: (targetIds) => set({ deferredSshReconnectTargets: targetIds }),
    removeDeferredSshReconnectTarget: (targetId) =>
      set((s) => ({
        deferredSshReconnectTargets: s.deferredSshReconnectTargets.filter((id) => id !== targetId)
      })),
    removeDeferredSshSessionId: (tabId) =>
      set((s) => {
        if (!s.deferredSshSessionIdsByTabId[tabId]) {
          return s
        }
        const next = { ...s.deferredSshSessionIdsByTabId }
        delete next[tabId]
        return { deferredSshSessionIdsByTabId: next }
      })
  }
}
