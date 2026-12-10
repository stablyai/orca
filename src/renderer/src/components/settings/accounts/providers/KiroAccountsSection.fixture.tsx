import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { createEmptyRateLimitState } from '../../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import { KiroAccountsSection } from './KiroAccountsSection'

const RESETS_AT = Date.parse('2027-01-01T00:00:00.000Z')

export const signedIn = defineFixture({
  width: 680,
  setup: () => {
    window.api.kiroAccounts = {
      getStatus: async () => ({
        signedIn: true,
        planType: 'KIRO PRO+',
        region: 'us-east-1',
        credentialSource: 'kiro-cli',
        tokenFresh: true,
        error: null
      })
    }
  },
  store: {
    rateLimits: createEmptyRateLimitState({
      kiroAuthConfigured: true,
      kiro: {
        provider: 'kiro',
        session: null,
        weekly: null,
        monthly: {
          usedPercent: 42.5,
          windowMinutes: 43_200,
          resetsAt: RESETS_AT,
          resetDescription: null,
          usedAmount: 850,
          limitAmount: 2000,
          unit: 'credits'
        },
        extraUsage: {
          unit: 'credits',
          enabled: true,
          disabledReason: null,
          resetsAt: RESETS_AT,
          balance: 500,
          unlimited: false
        },
        planType: 'KIRO PRO+',
        updatedAt: Date.parse('2026-12-10T12:00:00.000Z'),
        error: null,
        status: 'ok',
        usageMetadata: {
          source: 'oauth',
          credentialSource: 'kiro-cli'
        }
      }
    })
  },
  render: () => (
    <div className="settings-view-shell p-6">
      <KiroAccountsSection />
    </div>
  )
})
