// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import type { GrokAccountStatus } from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { GrokAccountsSection } from './GrokAccountsSection'

const initialRateLimits = useAppStore.getState().rateLimits

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  useAppStore.setState({ rateLimits: initialRateLimits })
})

function stubGrokStatus(status: GrokAccountStatus): void {
  vi.stubGlobal('api', {
    grokAccounts: {
      getStatus: vi.fn().mockResolvedValue(status)
    }
  })
}

describe('GrokAccountsSection', () => {
  it('omits the Refresh usage instruction for an expired Grok Build 2.0 session', async () => {
    stubGrokStatus({
      signedIn: true,
      email: 'builder@example.test',
      teamId: null,
      tokenFresh: false,
      usageSupported: false,
      error: null
    })
    useAppStore.setState({
      rateLimits: {
        ...initialRateLimits,
        grok: {
          provider: 'grok',
          session: null,
          weekly: null,
          updatedAt: 1_000,
          error: 'Grok usage is not available yet for Grok Build 2.0 sign-ins',
          status: 'unavailable',
          usageMetadata: { unsupportedUsage: true }
        }
      }
    })

    render(<GrokAccountsSection />)

    expect(
      await screen.findByText(
        'Grok sign-in expired — run grok on the computer running Quibo; sign in if prompted. No chat message is needed.'
      )
    ).toBeTruthy()
    expect(
      screen.getByText('Grok usage is not available yet for Grok Build 2.0 sign-ins')
    ).toBeTruthy()
    expect(screen.queryByText(/then click Refresh usage/i)).toBeNull()
  })

  it('keeps the Refresh usage instruction for an expired standard xAI session', async () => {
    stubGrokStatus({
      signedIn: true,
      email: 'xai@example.test',
      teamId: null,
      tokenFresh: false,
      usageSupported: true,
      error: null
    })
    useAppStore.setState({
      rateLimits: {
        ...initialRateLimits,
        grok: {
          provider: 'grok',
          session: null,
          weekly: null,
          updatedAt: 1_000,
          error:
            'Grok sign-in expired — run grok on the computer running Quibo; sign in if prompted. No chat message is needed.',
          status: 'error',
          usageMetadata: { failureKind: 'delegated-refresh-required', source: 'oauth' }
        }
      }
    })

    render(<GrokAccountsSection />)

    expect(await screen.findByText(/then click Refresh usage/i)).toBeTruthy()
  })
})
