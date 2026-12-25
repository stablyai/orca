import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { createEmptyRateLimitState } from '../../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import {
  COPILOT_AIC_BUCKET_NAME,
  COPILOT_CHAT_BUCKET_NAME,
  COPILOT_COMPLETIONS_BUCKET_NAME
} from '../../../../../../shared/agent-usage/rate-limits/copilot-usage-buckets'
import { CopilotAccountsSection } from './CopilotAccountsSection'

const RESETS_AT = Date.parse('2027-01-01T00:00:00.000Z')

export const signedIn = defineFixture({
  width: 680,
  setup: () => {
    window.api.copilotAccounts = {
      getStatus: async () => ({
        signedIn: true,
        login: 'nwparker',
        host: 'github.com',
        planType: 'Max',
        source: 'gh-cli',
        mismatchLogin: null,
        error: null
      })
    }
  },
  store: {
    rateLimits: createEmptyRateLimitState({
      copilotAuthConfigured: true,
      copilot: {
        provider: 'copilot',
        session: null,
        weekly: null,
        monthly: null,
        planType: 'Max',
        updatedAt: Date.parse('2026-12-03T12:00:00.000Z'),
        error: null,
        status: 'ok',
        buckets: [
          {
            name: COPILOT_AIC_BUCKET_NAME,
            usedPercent: 0.3,
            windowMinutes: 43_200,
            resetsAt: RESETS_AT,
            resetDescription: null
          },
          {
            name: COPILOT_CHAT_BUCKET_NAME,
            usedPercent: 0,
            windowMinutes: 43_200,
            resetsAt: RESETS_AT,
            resetDescription: null
          },
          {
            name: COPILOT_COMPLETIONS_BUCKET_NAME,
            usedPercent: 0,
            windowMinutes: 43_200,
            resetsAt: RESETS_AT,
            resetDescription: null
          }
        ]
      }
    })
  },
  render: () => (
    <div className="settings-view-shell p-6">
      <CopilotAccountsSection />
    </div>
  )
})
