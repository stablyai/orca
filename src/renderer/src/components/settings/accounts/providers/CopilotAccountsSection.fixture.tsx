import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type {
  CopilotAccountStatus,
  ProviderRateLimits
} from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { CopilotAccountsSection } from './CopilotAccountsSection'

const ACCOUNT: CopilotAccountStatus = {
  signedIn: true,
  login: 'octocat',
  planType: 'pro',
  error: null,
  configRead: 'ok'
}

function usage(login: string | null): ProviderRateLimits {
  return {
    provider: 'copilot',
    status: 'ok',
    session: null,
    weekly: null,
    updatedAt: 1,
    error: null,
    usageMetadata: { copilotLogin: login },
    buckets: [
      {
        name: 'AIC',
        usedPercent: 12,
        windowMinutes: 43_200,
        resetsAt: null,
        resetDescription: 'December 1'
      },
      {
        name: 'Chat',
        usedPercent: 40,
        windowMinutes: 43_200,
        resetsAt: null,
        resetDescription: null
      },
      {
        name: 'Completions',
        usedPercent: 55,
        windowMinutes: 43_200,
        resetsAt: null,
        resetDescription: null
      }
    ]
  }
}

export const loginNotices = defineFixture({
  width: 760,
  render: () => (
    <div className="flex flex-col gap-6 bg-background p-4 text-foreground">
      <div>
        <p className="mb-2 text-xs font-medium">Unconfirmed sign-in</p>
        <CopilotAccountsSection status={ACCOUNT} usage={usage(null)} />
      </div>
      <div>
        <p className="mb-2 text-xs font-medium">Confirmed mismatch</p>
        <CopilotAccountsSection status={ACCOUNT} usage={usage('other-user')} />
      </div>
    </div>
  )
})
