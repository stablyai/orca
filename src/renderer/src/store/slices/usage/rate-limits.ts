import type { StateCreator } from 'zustand'
import type {
  RateLimitRuntimeTarget,
  RateLimitState
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { createEmptyRateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import type { AppState } from '../../types'

export type RateLimitSlice = {
  rateLimits: RateLimitState
  fetchRateLimits: () => Promise<void>
  refreshRateLimits: () => Promise<void>
  refreshGrokRateLimits: () => Promise<void>
  refreshCursorRateLimits: () => Promise<void>
  refreshOpenCodeGoRateLimits: () => Promise<void>
  refreshZcodeRateLimits: () => Promise<void>
  refreshAntigravityRateLimits: () => Promise<void>
  refreshClaudeRateLimitsForTarget: (target: RateLimitRuntimeTarget) => Promise<void>
  refreshCodexRateLimitsForTarget: (target: RateLimitRuntimeTarget) => Promise<void>
  consumeCodexRateLimitResetCredit: () => Promise<void>
  fetchInactiveClaudeAccountUsage: () => Promise<void>
  fetchInactiveCodexAccountUsage: () => Promise<void>
  setRateLimitsFromPush: (state: RateLimitState) => void
}

export const createRateLimitSlice: StateCreator<AppState, [], [], RateLimitSlice> = (set, get) => ({
  rateLimits: createEmptyRateLimitState(),

  fetchRateLimits: async () => {
    try {
      const state = await window.api.rateLimits.get()
      set({ rateLimits: state })
    } catch (error) {
      console.error('Failed to fetch rate limits:', error)
    }
  },

  refreshRateLimits: async () => {
    try {
      const state = await window.api.rateLimits.refresh()
      set({ rateLimits: state })
    } catch (error) {
      console.error('Failed to refresh rate limits:', error)
    }
  },

  refreshGrokRateLimits: async () => {
    try {
      const state = await window.api.rateLimits.refreshGrok()
      set({ rateLimits: state })
    } catch (error) {
      console.error('Failed to refresh Grok usage:', error)
    }
  },

  refreshCursorRateLimits: async () => {
    try {
      const state = await window.api.rateLimits.refreshCursor()
      set({ rateLimits: state })
    } catch (error) {
      console.error('Failed to refresh Cursor usage:', error)
    }
  },

  refreshOpenCodeGoRateLimits: async () => {
    try {
      const state = await window.api.rateLimits.refreshOpenCodeGo()
      set({ rateLimits: state })
    } catch (error) {
      console.error('Failed to refresh OpenCode Go usage:', error)
    }
  },

  refreshZcodeRateLimits: async () => {
    try {
      const state = await window.api.rateLimits.refreshZcode()
      set({ rateLimits: state })
    } catch (error) {
      console.error('Failed to refresh ZCode usage:', error)
    }
  },

  refreshAntigravityRateLimits: async () => {
    try {
      const state = await window.api.rateLimits.refreshAntigravity()
      set({ rateLimits: state })
    } catch (error) {
      console.error('Failed to refresh Antigravity usage:', error)
    }
  },

  refreshClaudeRateLimitsForTarget: async (target) => {
    const current = get().rateLimits
    const targetChanged =
      current.claudeTarget.runtime !== target.runtime ||
      current.claudeTarget.wslDistro !== target.wslDistro
    set({
      rateLimits: {
        ...current,
        claudeTarget: target,
        claude:
          current.claude && !targetChanged
            ? { ...current.claude, status: 'fetching' }
            : {
                provider: 'claude',
                session: null,
                weekly: null,
                updatedAt: 0,
                error: null,
                status: 'fetching'
              }
      }
    })
    try {
      const state = await window.api.rateLimits.refreshClaudeForTarget(target)
      set({ rateLimits: state })
    } catch (error) {
      console.error('Failed to refresh Claude usage for runtime:', error)
    }
  },

  refreshCodexRateLimitsForTarget: async (target) => {
    const current = get().rateLimits
    const targetChanged =
      current.codexTarget.runtime !== target.runtime ||
      current.codexTarget.wslDistro !== target.wslDistro
    set({
      rateLimits: {
        ...current,
        codexTarget: target,
        codex:
          current.codex && !targetChanged
            ? { ...current.codex, status: 'fetching' }
            : {
                provider: 'codex',
                session: null,
                weekly: null,
                updatedAt: 0,
                error: null,
                status: 'fetching'
              }
      }
    })
    try {
      const state = await window.api.rateLimits.refreshCodexForTarget(target)
      set({ rateLimits: state })
    } catch (error) {
      console.error('Failed to refresh Codex usage for runtime:', error)
    }
  },

  consumeCodexRateLimitResetCredit: async () => {
    try {
      const result = await window.api.rateLimits.consumeCodexResetCredit()
      set({ rateLimits: result.state })
    } catch (error) {
      console.error('Failed to consume Codex rate-limit reset:', error)
      throw error
    }
  },

  fetchInactiveClaudeAccountUsage: async () => {
    try {
      await window.api.rateLimits.fetchInactiveClaudeAccounts()
    } catch (error) {
      console.error('Failed to fetch inactive Claude account usage:', error)
    }
  },

  fetchInactiveCodexAccountUsage: async () => {
    try {
      await window.api.rateLimits.fetchInactiveCodexAccounts()
    } catch (error) {
      console.error('Failed to fetch inactive Codex account usage:', error)
    }
  },

  setRateLimitsFromPush: (state) => {
    set({ rateLimits: state })
  }
})
