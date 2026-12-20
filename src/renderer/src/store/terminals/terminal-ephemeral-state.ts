import { isClaudeAgent as isClaudeAgentDefault } from '../../../../shared/agent-status/title/agent-title-identity'
import { recordTerminalInputActivity } from '@/lib/terminal/input/terminal-input-activity-coalescing'
import { detectAgentStatusFromTitle } from '../../../../shared/agent-status/title/agent-title-status'
import type { StoreApi } from 'zustand'
import type { AppState } from '../types'
import { ensureKeyedStoreSync } from '../keyed-subscriptions/keyed-store-sync'
import { recordKeyedTerminalInput } from '../keyed-subscriptions/terminal-input-activity-store'
import type { TerminalSlice, TerminalStoreGet, TerminalStoreSet } from './terminal-state'

export function createTerminalEphemeralActions(
  set: TerminalStoreSet,
  get: TerminalStoreGet,
  isClaudeAgent = isClaudeAgentDefault,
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
    clearNativeChatLaunchPrompt: (tabId, expected) => {
      set((s) => {
        const current = s.nativeChatLaunchPromptByTabId[tabId]
        if (
          !current ||
          (expected && (current.createdAt !== expected.createdAt || current.text !== expected.text))
        ) {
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
    markNativeChatLaunchDraftAdopted: (tabId, scopeKey) => {
      set((s) => {
        const current = s.nativeChatLaunchDraftByTabId[tabId]
        if (!current || current.adopted) {
          return s
        }
        return {
          nativeChatLaunchDraftByTabId: {
            ...s.nativeChatLaunchDraftByTabId,
            [tabId]: {
              ...current,
              adopted: true,
              ...(scopeKey ? { adoptedByScopeKey: scopeKey } : {})
            }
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
    clearNativeChatLaunchDraft: (tabId, expected) => {
      set((s) => {
        const current = s.nativeChatLaunchDraftByTabId[tabId]
        if (
          !current ||
          (expected && (current.createdAt !== expected.createdAt || current.text !== expected.text))
        ) {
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
        // Why: a real pane write clears any ':seed' sentinel from seedCacheTimersForIdleTabs, avoiding phantom timers when the seed key doesn't match the real pane.
        const colonIdx = key.indexOf(':')
        const suffix = colonIdx === -1 ? null : key.slice(colonIdx + 1)
        const seedKey =
          colonIdx !== -1 && suffix !== 'seed' ? `${key.slice(0, colonIdx)}:seed` : null
        const hasStaleSeed = seedKey !== null && seedKey in s.cacheTimerByKey
        // Why: parked-pane watchers replay null-over-null on every working/exit transition; each redundant write runs every subscriber's selector.
        if (s.cacheTimerByKey[key] === ts && !hasStaleSeed) {
          return s
        }
        const next = { ...s.cacheTimerByKey, [key]: ts }
        if (seedKey !== null) {
          delete next[seedKey]
        }
        return { cacheTimerByKey: next }
      })
    },
    seedCacheTimersForIdleTabs: () => {
      // Why: tabs already idle when the feature is enabled mid-session missed their working→idle transition, so seed timers for them.
      const s = get()
      const now = Date.now()
      const updates: Record<string, number> = {}
      for (const tabs of Object.values(s.tabsByWorktree)) {
        for (const tab of tabs) {
          if (!tab.title || !isClaudeAgent(tab.title)) {
            continue
          }
          const status = detectAgentStatusFromTitle(tab.title)
          if (status === null || status === 'working') {
            continue
          }
          // Why: the store doesn't know which pane holds the idle session, so use a ':seed' sentinel; setCacheTimerStartedAt clears it on any real pane write.
          const key = `${tab.id}:seed`
          if (s.cacheTimerByKey[key] == null) {
            updates[key] = now
          }
        }
      }
      if (Object.keys(updates).length > 0) {
        set((s) => ({
          cacheTimerByKey: { ...s.cacheTimerByKey, ...updates }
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
