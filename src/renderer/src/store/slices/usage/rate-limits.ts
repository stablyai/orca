import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { ProviderAccountsSnapshot } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import type { StateCreator } from 'zustand'
import type {
  ClaudeRateLimitResetOutcome,
  CodexRateLimitResetOutcome,
  ProviderRateLimits,
  RateLimitRuntimeTarget,
  RateLimitState,
  RuntimeTargetUsageProvider,
  UseClaudeResetGrantRequest
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { createEmptyRateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import type { AppState } from '../../types'

export type RateLimitSlice = {
  rateLimits: RateLimitState
  fetchRateLimits: () => Promise<void>
  refreshRateLimits: (displayedAccounts?: readonly RuntimeTargetUsageProvider[]) => Promise<void>
  refreshProviderUsage: (provider: ProviderRateLimits['provider']) => Promise<void>
  refreshGrokRateLimits: () => Promise<void>
  refreshKimiRateLimits: () => Promise<void>
  refreshCursorRateLimits: () => Promise<void>
  refreshCopilotRateLimits: () => Promise<void>
  refreshOpenCodeGoRateLimits: () => Promise<void>
  refreshZcodeRateLimits: () => Promise<void>
  refreshDeepSeekRateLimits: () => Promise<void>
  refreshClaudeRateLimitsForTarget: (target: RateLimitRuntimeTarget) => Promise<void>
  refreshCodexRateLimitsForTarget: (target: RateLimitRuntimeTarget) => Promise<void>
  consumeCodexRateLimitResetCredit: () => Promise<CodexRateLimitResetOutcome>
  redeemClaudeResetGrant: (
    request: UseClaudeResetGrantRequest
  ) => Promise<ClaudeRateLimitResetOutcome>
  fetchInactiveClaudeAccountUsage: (nativeChatPreview?: boolean, force?: boolean) => Promise<void>
  fetchInactiveCodexAccountUsage: (force?: boolean) => Promise<void>
  fetchInactiveAntigravityAccountUsage: (force?: boolean) => Promise<void>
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

  refreshRateLimits: async (displayedAccounts) => {
    try {
      const state = await window.api.rateLimits.refresh(displayedAccounts)
      set({ rateLimits: state })
    } catch (error) {
      console.error('Failed to refresh rate limits:', error)
    }
  },

  refreshProviderUsage: async (provider) => {
    const state = get()
    const actions: Partial<Record<ProviderRateLimits['provider'], () => Promise<void>>> = {
      claude: async () => {
        await state.refreshClaudeRateLimitsForTarget(state.rateLimits.claudeTarget)
        if (!window.api.rateLimits.claudeTargetRefreshIncludesInactive) {
          await state.fetchInactiveClaudeAccountUsage(false, true)
        }
      },
      codex: async () => {
        await Promise.all([
          state.refreshCodexRateLimitsForTarget(state.rateLimits.codexTarget),
          state.fetchInactiveCodexAccountUsage(true)
        ])
      },
      antigravity: async () => {
        try {
          set({ rateLimits: await window.api.rateLimits.refreshAntigravity() })
        } catch (error) {
          console.error('Failed to refresh Antigravity usage:', error)
        }
        await state.fetchInactiveAntigravityAccountUsage(true)
      },
      'mistral-vibe': async () => {
        const snapshot = await callRuntimeRpc<ProviderAccountsSnapshot>(
          { kind: 'local' },
          'accounts.list',
          { refreshUsage: true, refreshProvider: 'mistral-vibe' },
          { timeoutMs: 35_000 }
        )
        if (snapshot.rateLimits) {
          set({ rateLimits: snapshot.rateLimits })
        }
      },
      grok: state.refreshGrokRateLimits,
      kimi: state.refreshKimiRateLimits,
      cursor: state.refreshCursorRateLimits,
      copilot: state.refreshCopilotRateLimits,
      'opencode-go': state.refreshOpenCodeGoRateLimits,
      zcode: state.refreshZcodeRateLimits,
      deepseek: state.refreshDeepSeekRateLimits
    }
    await actions[provider]?.()
  },

  refreshGrokRateLimits: async () => {
    try {
      const state = await window.api.rateLimits.refreshGrok()
      set({ rateLimits: state })
    } catch (error) {
      console.error('Failed to refresh Grok usage:', error)
    }
  },

  refreshKimiRateLimits: async () => {
    try {
      const state = await window.api.rateLimits.refreshKimi()
      set({ rateLimits: state })
    } catch (error) {
      console.error('Failed to refresh Kimi usage:', error)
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

  refreshCopilotRateLimits: async () => {
    try {
      const state = await window.api.rateLimits.refreshCopilot()
      set({ rateLimits: state })
    } catch (error) {
      console.error('Failed to refresh Copilot usage:', error)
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

  refreshDeepSeekRateLimits: async () => {
    try {
      const state = await window.api.rateLimits.refreshDeepSeek()
      set({ rateLimits: state })
    } catch (error) {
      console.error('Failed to refresh DeepSeek balance:', error)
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
      return result.outcome
    } catch (error) {
      console.error('Failed to consume Codex rate-limit reset:', error)
      throw error
    }
  },

  redeemClaudeResetGrant: async (request) => {
    try {
      const result = await window.api.rateLimits.useClaudeResetGrant(request)
      if (result.state) {
        set({ rateLimits: result.state })
      }
      return result.outcome
    } catch (error) {
      console.error('Failed to use Claude rate-limit reset:', error)
      throw error
    }
  },

  fetchInactiveClaudeAccountUsage: async (nativeChatPreview, force) => {
    try {
      await window.api.rateLimits.fetchInactiveClaudeAccounts(nativeChatPreview, force)
    } catch (error) {
      console.error('Failed to fetch inactive Claude account usage:', error)
    }
  },

  fetchInactiveCodexAccountUsage: async (force) => {
    try {
      await window.api.rateLimits.fetchInactiveCodexAccounts(force)
    } catch (error) {
      console.error('Failed to fetch inactive Codex account usage:', error)
    }
  },

  fetchInactiveAntigravityAccountUsage: async (force) => {
    try {
      await window.api.rateLimits.fetchInactiveAntigravityAccounts(force)
    } catch (error) {
      console.error('Failed to fetch inactive Antigravity account usage:', error)
    }
  },

  setRateLimitsFromPush: (state) => {
    set({ rateLimits: state })
  }
})
