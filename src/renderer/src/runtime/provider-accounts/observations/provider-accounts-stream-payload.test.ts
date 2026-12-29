import { describe, expect, it } from 'vitest'
import type {
  ProviderRateLimits,
  RateLimitState
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import {
  normalizeOmittedCodebuddySlot,
  withCodebuddyStateFallback
} from './provider-accounts-stream-payload'

const accounts = {
  claude: {
    accounts: [],
    activeAccountId: null,
    activeAccountIdsByRuntime: { host: null, wsl: {} }
  },
  codex: { accounts: [], activeAccountId: null, activeAccountIdsByRuntime: { host: null, wsl: {} } }
}

// An older host's snapshot: every slot null, no CodeBuddy key at all.
function rateLimitsWithoutCodebuddy(): Omit<RateLimitState, 'codebuddy'> {
  return {
    claude: null,
    codex: null,
    gemini: null,
    opencodeGo: null,
    kimi: null,
    minimax: null,
    grok: null,
    antigravity: null,
    cursor: null,
    copilot: null,
    zcode: null,
    muse: null,
    deepseek: null,
    mistralVibe: null,
    minimaxCookieConfigured: false,
    minimaxApiKeyConfigured: false,
    opencodeGoApiKeyConfigured: false,
    grokAuthConfigured: false,
    cursorAuthConfigured: false,
    copilotAuthConfigured: false,
    claudeTarget: { runtime: 'host', wslDistro: null },
    codexTarget: { runtime: 'host', wslDistro: null },
    inactiveClaudeAccounts: [],
    inactiveCodexAccounts: []
  }
}

describe('normalizeOmittedCodebuddySlot', () => {
  it('settles a CodeBuddy slot an older host omitted as unavailable, not pending', () => {
    const rateLimits = normalizeOmittedCodebuddySlot(rateLimitsWithoutCodebuddy())
    expect(rateLimits.codebuddy).toEqual({
      provider: 'codebuddy',
      session: null,
      weekly: null,
      updatedAt: 0,
      error: null,
      status: 'unavailable'
    })
  })

  it('keeps a present null slot as a genuine pending first reading', () => {
    const rateLimits = normalizeOmittedCodebuddySlot({
      ...rateLimitsWithoutCodebuddy(),
      codebuddy: null
    })
    expect(rateLimits.codebuddy).toBeNull()
  })

  it('keeps an existing CodeBuddy reading untouched', () => {
    const reading: ProviderRateLimits = {
      provider: 'codebuddy',
      session: null,
      weekly: null,
      updatedAt: 42,
      error: null,
      status: 'ok'
    }
    const rateLimits = normalizeOmittedCodebuddySlot({
      ...rateLimitsWithoutCodebuddy(),
      codebuddy: reading
    })
    expect(rateLimits.codebuddy).toBe(reading)
  })
})

describe('withCodebuddyStateFallback', () => {
  it('normalizes an omitted CodeBuddy slot on refresh and subscription snapshots', () => {
    const snapshot = withCodebuddyStateFallback({
      ...accounts,
      rateLimits: rateLimitsWithoutCodebuddy()
    })
    expect(snapshot.rateLimits?.codebuddy).toMatchObject({
      provider: 'codebuddy',
      status: 'unavailable',
      updatedAt: 0
    })
  })

  it('preserves a null CodeBuddy slot and a null-usage snapshot', () => {
    const pending = withCodebuddyStateFallback({
      ...accounts,
      rateLimits: { ...rateLimitsWithoutCodebuddy(), codebuddy: null }
    })
    expect(pending.rateLimits?.codebuddy).toBeNull()

    const noUsage = withCodebuddyStateFallback({ ...accounts, rateLimits: null })
    expect(noUsage.rateLimits).toBeNull()
  })
})
