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

const LONG_ERROR =
  "Error: ENOENT: no such file or directory, open 'C:\\Users\\dev\\AppData\\Local\\github-copilot\\secure-storage\\accounts\\hosts.json'"

// A failed status read quotes the credential file path; it must wrap in the narrow account row.
export const statusLoadFailed = defineFixture({
  width: 420,
  setup: () => {
    window.api.copilotAccounts = {
      getStatus: async () => ({
        signedIn: false,
        login: null,
        host: null,
        planType: null,
        source: null,
        mismatchLogin: null,
        error: LONG_ERROR
      })
    }
  },
  render: () => (
    <div className="settings-view-shell p-6">
      <CopilotAccountsSection />
    </div>
  ),
  interact: async (frame) => {
    let line: HTMLParagraphElement | undefined
    for (let i = 0; i < 20 && !line; i += 1) {
      line = [...frame.querySelectorAll('p')].find((p) => p.textContent?.includes('github-copilot'))
      if (!line) {
        await new Promise((resolve) => requestAnimationFrame(resolve))
      }
    }
    if (!line) {
      throw new Error('A failed status read must show its error')
    }
    const range = document.createRange()
    range.selectNodeContents(line)
    if (range.getBoundingClientRect().width > line.clientWidth + 1) {
      throw new Error('The status error must wrap inside the account row')
    }
  }
})
