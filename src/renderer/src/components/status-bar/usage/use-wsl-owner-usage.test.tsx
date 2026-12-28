// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  ProviderRateLimits,
  RuntimeTargetUsageRead,
  TargetUsageReadProvider
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { createEmptyRateLimitState } from '#shared/agent-usage/rate-limits/rate-limit-state-factory'
import { useAppStore } from '@/store/index'
import { useWslOwnerUsage } from './use-wsl-owner-usage'

const ORIGINAL_API = window.api
const INITIAL_STORE_STATE = {
  settings: useAppStore.getState().settings,
  statusBarVisible: useAppStore.getState().statusBarVisible,
  statusBarItems: useAppStore.getState().statusBarItems
}

function installRateLimitsApi(
  readUsageForRuntimeTarget: Window['api']['rateLimits']['readUsageForRuntimeTarget']
): void {
  Object.defineProperty(window, 'api', {
    configurable: true,
    writable: true,
    value: {
      ...ORIGINAL_API,
      rateLimits: {
        ...ORIGINAL_API?.rateLimits,
        readUsageForRuntimeTarget
      }
    }
  })
}

function copilotOk(login = 'wsl-dev'): ProviderRateLimits {
  return {
    provider: 'copilot',
    planType: 'Pro',
    session: null,
    weekly: null,
    monthly: { usedPercent: 20, windowMinutes: 43_200, resetsAt: null, resetDescription: null },
    buckets: [],
    updatedAt: Date.now(),
    error: null,
    status: 'ok',
    usageMetadata: {
      source: 'cli',
      credentialSource: 'cli-cache',
      authProvenance: `github.com:${login}`,
      account: { id: login, email: null }
    }
  }
}

function copilotSignedOut(error: string): ProviderRateLimits {
  return {
    provider: 'copilot',
    session: null,
    weekly: null,
    monthly: null,
    buckets: [],
    updatedAt: Date.now(),
    error,
    status: 'unavailable',
    usageMetadata: { source: 'cli', failureKind: 'missing-credentials' }
  }
}

function copilotDisabled(): ProviderRateLimits {
  return {
    provider: 'copilot',
    session: null,
    weekly: null,
    updatedAt: 0,
    error: null,
    status: 'unavailable'
  }
}

describe('useWslOwnerUsage (Copilot WSL-only sign-in)', () => {
  beforeEach(() => {
    useAppStore.setState({
      settings: null,
      statusBarVisible: true,
      statusBarItems: ['claude', 'codex', 'copilot', 'grok']
    })
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    window.api = ORIGINAL_API
    useAppStore.setState(INITIAL_STORE_STATE)
  })

  it('reads Copilot usage from WSL even when Windows has no Copilot sign-in', async () => {
    const requestedProviders: TargetUsageReadProvider[][] = []
    const wslReading = copilotOk('wsl-dev')
    const readUsageForRuntimeTarget = vi.fn(
      async (_target: unknown, providers: readonly TargetUsageReadProvider[]) => {
        requestedProviders.push([...providers])
        const response: RuntimeTargetUsageRead = {}
        for (const provider of providers) {
          response[provider] = {
            accountId: null,
            reading: provider === 'copilot' ? wslReading : null
          }
        }
        return response
      }
    )
    installRateLimitsApi(readUsageForRuntimeTarget)

    const local = createEmptyRateLimitState({
      copilot: copilotSignedOut('No GitHub Copilot CLI sign-in found on this computer.'),
      copilotAuthConfigured: false
    })

    const { result } = renderHook(() =>
      useWslOwnerUsage('Ubuntu', local, 'Ubuntu', { includeAntigravity: false })
    )

    await waitFor(() => {
      expect(result.current.state?.kind).toBe('remote')
      expect(
        result.current.state?.kind === 'remote' ? result.current.state.rateLimits.copilot : null
      ).toEqual(wslReading)
    })

    expect(requestedProviders.some((batch) => batch.includes('copilot'))).toBe(true)
    expect(
      result.current.state?.kind === 'remote'
        ? result.current.state.rateLimits.copilotAuthConfigured
        : false
    ).toBe(true)
  })

  it('applies the 30-minute cooldown when WSL has no Copilot sign-in and allows forced refresh', async () => {
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1_000_000)
    let wslCopilotReading: ProviderRateLimits = copilotSignedOut(
      'No GitHub Copilot CLI sign-in found in WSL (Ubuntu).'
    )
    let copilotCalls = 0
    const readUsageForRuntimeTarget = vi.fn(
      async (_target: unknown, providers: readonly TargetUsageReadProvider[]) => {
        const response: RuntimeTargetUsageRead = {}
        for (const provider of providers) {
          if (provider === 'copilot') {
            copilotCalls += 1
          }
          response[provider] = {
            accountId: null,
            reading: provider === 'copilot' ? wslCopilotReading : null
          }
        }
        return response
      }
    )
    installRateLimitsApi(readUsageForRuntimeTarget)

    const local = createEmptyRateLimitState({
      copilot: copilotSignedOut('No GitHub Copilot CLI sign-in found on this computer.'),
      copilotAuthConfigured: false
    })

    const { result } = renderHook(() =>
      useWslOwnerUsage('Ubuntu-NoCopilot', local, 'Ubuntu-NoCopilot', {
        includeAntigravity: false
      })
    )

    await waitFor(() => {
      expect(copilotCalls).toBe(1)
      expect(
        result.current.state?.kind === 'remote'
          ? result.current.state.rateLimits.copilot?.usageMetadata?.failureKind
          : null
      ).toBe('missing-credentials')
    })

    expect(
      result.current.state?.kind === 'remote'
        ? result.current.state.rateLimits.copilotAuthConfigured
        : true
    ).toBe(false)

    // Focus events within the 30-minute cooldown must not re-run the WSL Copilot read.
    nowSpy.mockReturnValue(1_000_000 + 5 * 60 * 1000)
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    await Promise.resolve()
    expect(copilotCalls).toBe(1)

    // Explicit refresh bypasses the 30-minute cooldown and picks up a newly created WSL sign-in.
    wslCopilotReading = copilotOk('newly-signed-in')
    await act(async () => {
      await result.current.refresh(undefined, 'copilot')
    })

    expect(copilotCalls).toBe(2)
    expect(
      result.current.state?.kind === 'remote' ? result.current.state.rateLimits.copilot : null
    ).toEqual(wslCopilotReading)
    expect(
      result.current.state?.kind === 'remote'
        ? result.current.state.rateLimits.copilotAuthConfigured
        : false
    ).toBe(true)

    nowSpy.mockRestore()
  })

  it('skips WSL Copilot reads when Copilot is disabled in settings or snapshot', async () => {
    const requestedProviders: TargetUsageReadProvider[][] = []
    const readUsageForRuntimeTarget = vi.fn(
      async (_target: unknown, providers: readonly TargetUsageReadProvider[]) => {
        requestedProviders.push([...providers])
        const response: RuntimeTargetUsageRead = {}
        for (const provider of providers) {
          response[provider] = { accountId: null, reading: null }
        }
        return response
      }
    )
    installRateLimitsApi(readUsageForRuntimeTarget)

    const local = createEmptyRateLimitState({
      copilot: copilotDisabled(),
      copilotAuthConfigured: false
    })

    renderHook(() =>
      useWslOwnerUsage('Ubuntu-Disabled', local, 'Ubuntu-Disabled', { includeAntigravity: false })
    )

    await waitFor(() => {
      expect(readUsageForRuntimeTarget).toHaveBeenCalled()
    })
    expect(requestedProviders.some((batch) => batch.includes('copilot'))).toBe(false)
  })

  it('retains WSL failure status and transient-error backoff on probe failure when desktop Copilot is configured', async () => {
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(2_000_000)
    let copilotCalls = 0
    const readUsageForRuntimeTarget = vi.fn(
      async (_target: unknown, providers: readonly TargetUsageReadProvider[]) => {
        const response: RuntimeTargetUsageRead = {}
        for (const provider of providers) {
          if (provider === 'copilot') {
            copilotCalls += 1
            response.copilot = { accountId: null, reading: null, probeFailed: true }
          } else {
            response[provider] = { accountId: null, reading: null }
          }
        }
        return response
      }
    )
    installRateLimitsApi(readUsageForRuntimeTarget)

    const local = createEmptyRateLimitState({
      copilot: copilotOk('win-dev'),
      copilotAuthConfigured: true
    })

    const { result } = renderHook(() =>
      useWslOwnerUsage('Ubuntu-ProbeFail-Configured', local, 'Ubuntu-ProbeFail-Configured', {
        includeAntigravity: false
      })
    )

    await waitFor(() => {
      expect(copilotCalls).toBe(1)
      expect(
        result.current.state?.kind === 'remote' ? result.current.state.rateLimits.copilot : null
      ).toMatchObject({
        status: 'error',
        usageMetadata: { unverifiableOwner: true }
      })
    })

    // 90s plain TTL must not bypass the 180s first-failure backoff.
    nowSpy.mockReturnValue(2_000_000 + 100_000)
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    await Promise.resolve()
    expect(copilotCalls).toBe(1)

    // After the 180s backoff elapses, a second failure doubles the backoff to 360s.
    nowSpy.mockReturnValue(2_000_000 + 180_000)
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    await waitFor(() => {
      expect(copilotCalls).toBe(2)
    })

    nowSpy.mockReturnValue(2_000_000 + 180_000 + 200_000)
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    await Promise.resolve()
    expect(copilotCalls).toBe(2)

    nowSpy.mockRestore()
  })

  it('suppresses error chip while still backing off on probe failure when desktop Copilot is unconfigured', async () => {
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(3_000_000)
    let copilotCalls = 0
    const readUsageForRuntimeTarget = vi.fn(
      async (_target: unknown, providers: readonly TargetUsageReadProvider[]) => {
        const response: RuntimeTargetUsageRead = {}
        for (const provider of providers) {
          if (provider === 'copilot') {
            copilotCalls += 1
            response.copilot = { accountId: null, reading: null, probeFailed: true }
          } else {
            response[provider] = { accountId: null, reading: null }
          }
        }
        return response
      }
    )
    installRateLimitsApi(readUsageForRuntimeTarget)

    const local = createEmptyRateLimitState({
      copilot: copilotSignedOut('No GitHub Copilot CLI sign-in found on this computer.'),
      copilotAuthConfigured: false
    })

    const { result } = renderHook(() =>
      useWslOwnerUsage('Ubuntu-ProbeFail-Unconfigured', local, 'Ubuntu-ProbeFail-Unconfigured', {
        includeAntigravity: false
      })
    )

    await waitFor(() => {
      expect(copilotCalls).toBe(1)
      expect(result.current.pendingProviders).not.toContain('copilot')
    })

    expect(
      result.current.state?.kind === 'remote' ? result.current.state.rateLimits.copilot : undefined
    ).toBeNull()
    expect(
      result.current.state?.kind === 'remote'
        ? result.current.state.rateLimits.copilotAuthConfigured
        : true
    ).toBe(false)

    // Probe failure still honors 180s transient-error backoff instead of 90s plain TTL.
    nowSpy.mockReturnValue(3_000_000 + 100_000)
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    await Promise.resolve()
    expect(copilotCalls).toBe(1)

    nowSpy.mockRestore()
  })

  it('keeps intentional null (stopped distro) free of error chips and on normal 90s TTL', async () => {
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(4_000_000)
    let copilotCalls = 0
    const readUsageForRuntimeTarget = vi.fn(
      async (_target: unknown, providers: readonly TargetUsageReadProvider[]) => {
        const response: RuntimeTargetUsageRead = {}
        for (const provider of providers) {
          if (provider === 'copilot') {
            copilotCalls += 1
          }
          response[provider] = { accountId: null, reading: null }
        }
        return response
      }
    )
    installRateLimitsApi(readUsageForRuntimeTarget)

    const local = createEmptyRateLimitState({
      copilot: copilotOk('win-dev'),
      copilotAuthConfigured: true
    })

    const { result } = renderHook(() =>
      useWslOwnerUsage('Ubuntu-StoppedDistro', local, 'Ubuntu-StoppedDistro', {
        includeAntigravity: false
      })
    )

    await waitFor(() => {
      expect(copilotCalls).toBe(1)
      expect(result.current.pendingProviders).not.toContain('copilot')
    })

    expect(
      result.current.state?.kind === 'remote' ? result.current.state.rateLimits.copilot : undefined
    ).toBeNull()

    // Normal 90s TTL applies (no transient-error backoff).
    nowSpy.mockReturnValue(4_000_000 + 90_000)
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    await waitFor(() => {
      expect(copilotCalls).toBe(2)
    })

    nowSpy.mockRestore()
  })
})
