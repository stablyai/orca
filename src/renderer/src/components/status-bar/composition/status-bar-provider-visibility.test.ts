import { describe, expect, it } from 'vitest'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { createEmptyRateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import { isAntigravityStatusBarItemAvailable } from './status-bar-agent-gating'
import { needsUsageRefresh } from '../usage/usage-row-actions'
import {
  getVisibleUsageProvider,
  isAntigravityUsageConfigured,
  isProviderConfigured,
  isUsageEmptyState
} from './status-bar-provider-visibility'

const SIGNED_OUT_AGY: ProviderRateLimits = {
  provider: 'antigravity',
  session: null,
  weekly: null,
  updatedAt: 1,
  error: 'Antigravity usage is not available. Sign in with `agy` to report this account’s quota.',
  status: 'unavailable',
  usageMetadata: { source: 'cli', attemptedSources: ['cli'], failureKind: 'missing-credentials' }
}

const FETCHING_AGY: ProviderRateLimits = {
  provider: 'antigravity',
  session: null,
  weekly: null,
  updatedAt: 0,
  error: null,
  status: 'fetching'
}

const UNAVAILABLE = (provider: ProviderRateLimits['provider']): ProviderRateLimits => ({
  provider,
  session: null,
  weekly: null,
  updatedAt: 1,
  error: null,
  status: 'unavailable'
})

it('keeps the Cursor refresh action reachable after key rotation but hides a signed-out IDE', () => {
  const settings = { cursorAuthConfigured: false }
  const row = getVisibleUsageProvider(
    'cursor',
    {
      ...UNAVAILABLE('cursor'),
      status: 'error',
      error: 'Login unreadable',
      usageMetadata: { failureKind: 'keychain-unavailable' }
    },
    settings
  )
  expect(row && needsUsageRefresh(row, 0)).toBe(true)
  expect(getVisibleUsageProvider('cursor', UNAVAILABLE('cursor'), settings)).toBeNull()
})

describe('Antigravity status-bar visibility', () => {
  it('detects configured Antigravity across local, disabled, WSL, and remote hosts', () => {
    expect(
      isAntigravityUsageConfigured({
        remoteOwned: false,
        isWslOwner: false,
        detectedAgentIds: ['antigravity'],
        disabledTuiAgents: [],
        antigravity: SIGNED_OUT_AGY,
        antigravityAccounts: []
      })
    ).toBe(true)

    expect(
      isAntigravityUsageConfigured({
        remoteOwned: false,
        isWslOwner: false,
        detectedAgentIds: ['antigravity'],
        disabledTuiAgents: ['antigravity'],
        antigravity: SIGNED_OUT_AGY,
        antigravityAccounts: []
      })
    ).toBe(false)

    expect(
      isAntigravityUsageConfigured({
        remoteOwned: false,
        isWslOwner: false,
        detectedAgentIds: ['claude'],
        disabledTuiAgents: [],
        antigravity: SIGNED_OUT_AGY,
        antigravityAccounts: []
      })
    ).toBe(false)

    // WSL checks credentials before CLI presence, so missing-credentials alone must not show an uninstalled WSL agy.
    expect(
      isAntigravityUsageConfigured({
        remoteOwned: true,
        isWslOwner: true,
        detectedAgentIds: null,
        disabledTuiAgents: [],
        antigravity: SIGNED_OUT_AGY,
        antigravityAccounts: []
      })
    ).toBe(false)

    expect(
      isAntigravityUsageConfigured({
        remoteOwned: true,
        isWslOwner: false,
        detectedAgentIds: null,
        disabledTuiAgents: [],
        antigravity: SIGNED_OUT_AGY,
        antigravityAccounts: []
      })
    ).toBe(true)

    expect(
      isAntigravityUsageConfigured({
        remoteOwned: true,
        isWslOwner: false,
        detectedAgentIds: null,
        disabledTuiAgents: [],
        antigravity: { ...UNAVAILABLE('antigravity'), updatedAt: 0 },
        antigravityAccounts: [
          {
            accountId: 'acct-1',
            email: 'a@example.com',
            active: true,
            rateLimits: SIGNED_OUT_AGY
          }
        ]
      })
    ).toBe(false)

    expect(
      isAntigravityUsageConfigured({
        remoteOwned: true,
        isWslOwner: false,
        detectedAgentIds: null,
        disabledTuiAgents: [],
        antigravity: { ...FETCHING_AGY, usageMetadata: { failureKind: 'missing-credentials' } },
        antigravityAccounts: []
      })
    ).toBe(true)

    expect(
      isAntigravityUsageConfigured({
        remoteOwned: false,
        isWslOwner: false,
        detectedAgentIds: ['antigravity'],
        disabledTuiAgents: [],
        antigravity: {
          ...UNAVAILABLE('antigravity'),
          usageMetadata: { failureKind: 'cli-unavailable' }
        },
        antigravityAccounts: []
      })
    ).toBe(false)
  })

  it('shows Antigravity while chats bill Google Cloud, with no Google account saved', () => {
    const billed: ProviderRateLimits = {
      provider: 'antigravity',
      session: null,
      weekly: null,
      updatedAt: 1,
      error: null,
      status: 'unavailable',
      usageMetadata: { chatBilledMethod: 'gemini-api-key' }
    }
    for (const remoteOwned of [true, false]) {
      expect(
        isAntigravityUsageConfigured({
          remoteOwned,
          isWslOwner: false,
          detectedAgentIds: [],
          disabledTuiAgents: [],
          antigravity: billed,
          antigravityAccounts: []
        })
      ).toBe(true)
    }
    expect(isProviderConfigured(billed)).toBe(true)
  })

  it('keeps Antigravity item available during switch/sign-out when backed by saved accounts outside PATH', () => {
    expect(
      isAntigravityStatusBarItemAvailable(
        ['claude'],
        FETCHING_AGY,
        { runtime: 'host', wslDistro: null },
        true
      )
    ).toBe(true)
    expect(
      isAntigravityStatusBarItemAvailable(
        ['claude'],
        SIGNED_OUT_AGY,
        { runtime: 'host', wslDistro: null },
        true
      )
    ).toBe(true)
    expect(
      isAntigravityStatusBarItemAvailable(
        ['claude'],
        SIGNED_OUT_AGY,
        { runtime: 'host', wslDistro: null },
        false
      )
    ).toBe(false)
  })

  it('keeps Antigravity visible on sign-out, unread, and switch without empty CTA', () => {
    const settings = { antigravityConfigured: true }

    expect(getVisibleUsageProvider('antigravity', SIGNED_OUT_AGY, settings)).toBe(SIGNED_OUT_AGY)
    expect(getVisibleUsageProvider('antigravity', FETCHING_AGY, settings)).toBe(FETCHING_AGY)
    expect(getVisibleUsageProvider('antigravity', null, settings)?.status).toBe('fetching')
    expect(
      getVisibleUsageProvider('antigravity', SIGNED_OUT_AGY, { antigravityConfigured: false })
    ).toBeNull()

    expect(
      isUsageEmptyState(
        {
          claude: UNAVAILABLE('claude'),
          codex: UNAVAILABLE('codex'),
          gemini: UNAVAILABLE('gemini'),
          opencodeGo: UNAVAILABLE('opencode-go'),
          kimi: UNAVAILABLE('kimi'),
          minimax: UNAVAILABLE('minimax'),
          grok: UNAVAILABLE('grok'),
          antigravity: SIGNED_OUT_AGY,
          cursor: UNAVAILABLE('cursor'),
          copilot: UNAVAILABLE('copilot'),
          zcode: UNAVAILABLE('zcode'),
          muse: UNAVAILABLE('muse'),
          deepseek: UNAVAILABLE('deepseek')
        },
        settings
      )
    ).toBe(false)
  })
})

function unavailable(provider: ProviderRateLimits['provider']): ProviderRateLimits {
  return {
    provider,
    session: null,
    weekly: null,
    updatedAt: 1,
    error: null,
    status: 'unavailable'
  }
}

const settledProviders = createEmptyRateLimitState({
  claude: unavailable('claude'),
  codex: unavailable('codex'),
  gemini: unavailable('gemini'),
  opencodeGo: unavailable('opencode-go'),
  kimi: unavailable('kimi'),
  minimax: unavailable('minimax'),
  grok: unavailable('grok'),
  cursor: unavailable('cursor'),
  copilot: unavailable('copilot'),
  zcode: unavailable('zcode'),
  muse: unavailable('muse'),
  deepseek: unavailable('deepseek')
})

describe('isUsageEmptyState Kimchi compatibility', () => {
  it('treats an older host without Kimchi as absent, not pending', () => {
    expect(isUsageEmptyState({ ...settledProviders, kimchi: null }, {})).toBe(true)
  })

  it('keeps a genuine Kimchi fetch pending', () => {
    expect(
      isUsageEmptyState(
        {
          ...settledProviders,
          kimchi: {
            ...unavailable('kimchi'),
            updatedAt: 0,
            status: 'fetching'
          }
        },
        {}
      )
    ).toBe(false)
  })
})
