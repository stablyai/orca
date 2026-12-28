import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { AgentSessionUsageAccount } from '../../../../../shared/agent-session/lifecycle/accounts/agent-session-account-usage'
import { NativeChatAccountUsageCard } from './NativeChatAccountUsageCard'

const fixture = (runningAccount?: AgentSessionUsageAccount) =>
  defineFixture({
    width: 420,
    render: () => (
      <NativeChatAccountUsageCard
        provider="claude"
        notice={null}
        target={{ kind: 'local' }}
        onRetry={() => {}}
        result={{
          status: 'ok',
          account: { kind: 'managed', email: 'work@example.test' },
          runningAccount,
          rateLimits: {
            provider: 'claude',
            status: 'ok',
            session: {
              usedPercent: 35,
              windowMinutes: 300,
              resetsAt: null,
              resetDescription: null
            },
            weekly: {
              usedPercent: 60,
              windowMinutes: 10_080,
              resetsAt: null,
              resetDescription: null
            },
            updatedAt: 0,
            error: null
          }
        }}
      />
    )
  })

export const sameAccount = fixture()
export const runningOnAnotherAccount = fixture({ kind: 'managed', email: 'personal@example.test' })
