import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { AntigravityAccountState } from '../../../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import type {
  AntigravityAccountUsage,
  ProviderRateLimits
} from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import { agyAccountView } from './antigravity-account-view'
import { AntigravityAgyAccountRows } from './AntigravityAgyAccountRows'

const NOW = Date.now()
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

function reading(
  id: string,
  email: string,
  gemini: number,
  claude: number,
  updatedAgo: number,
  resetIn = 5 * DAY
): ProviderRateLimits {
  const bucket = (name: string, usedPercent: number, windowMinutes: number, at: number) => ({
    name,
    group: name,
    usedPercent,
    windowMinutes,
    resetsAt: NOW + at,
    resetDescription: null
  })
  return {
    provider: 'antigravity',
    session: null,
    weekly: {
      usedPercent: Math.max(gemini, claude),
      windowMinutes: 10_080,
      resetsAt: NOW + resetIn,
      resetDescription: null
    },
    buckets: [
      bucket('Gemini models', gemini, 10_080, resetIn),
      bucket('Claude/GPT models', claude, 10_080, resetIn - 3 * HOUR)
    ],
    updatedAt: NOW - updatedAgo,
    error: null,
    status: 'ok',
    usageMetadata: { source: 'cli', attemptedSources: ['cli'], account: { id, email } }
  }
}

const summary = (id: string) => ({
  id,
  email: `${id}@example.test`,
  subject: `${id}-sub`,
  authMethod: 'consumer',
  createdAt: NOW - DAY,
  updatedAt: NOW - HOUR
})

const state: AntigravityAccountState = {
  accounts: ['work', 'spent', 'stale', 'failed'].map(summary),
  activeAccountId: 'work',
  selectedAccountId: 'work',
  currentAccount: {
    email: 'work@example.test',
    subject: 'work-sub',
    authMethod: 'consumer',
    identityKnown: true
  }
}

const live = reading('work', 'work@example.test', 42, 12, 2 * MINUTE)
const accountUsage: AntigravityAccountUsage[] = [
  { accountId: 'work', email: 'work@example.test', active: true, selected: true, rateLimits: live },
  {
    accountId: 'spent',
    email: 'spent@example.test',
    active: false,
    selected: false,
    rateLimits: reading('spent', 'spent@example.test', 100, 30, 18 * MINUTE)
  },
  {
    accountId: 'stale',
    email: 'stale@example.test',
    active: false,
    selected: false,
    rateLimits: reading('stale', 'stale@example.test', 64, 20, 9 * DAY, -2 * DAY)
  },
  {
    accountId: 'failed',
    email: 'failed@example.test',
    active: false,
    selected: false,
    rateLimits: null
  }
]

export const savedAccountsWithUsage = defineFixture({
  width: 720,
  render: () => (
    <div className="bg-background p-6">
      <SettingsGroup title="Antigravity">
        <AntigravityAgyAccountRows
          state={state}
          view={agyAccountView(state, live, accountUsage, [
            { accountId: 'failed', status: 'failed' }
          ])}
          error={null}
          busy={false}
          windowsHost={false}
          run={() => {}}
          rename={{
            editingId: null,
            pendingIds: new Set(),
            start: () => {},
            save: () => {},
            cancel: () => {}
          }}
        />
      </SettingsGroup>
    </div>
  )
})
