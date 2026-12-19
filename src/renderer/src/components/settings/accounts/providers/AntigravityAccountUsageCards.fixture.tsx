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
  [gemini5h, geminiWeekly]: [number | null, number],
  [claude5h, claudeWeekly]: [number, number | null],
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
  const session =
    gemini5h === null ? null : bucket('Gemini models', gemini5h, 300, Math.min(resetIn, 2 * HOUR))
  const weekly = bucket('Gemini models', geminiWeekly, 10_080, resetIn)
  return {
    provider: 'antigravity',
    session: session && { ...session },
    weekly: { ...weekly },
    buckets: [
      weekly,
      ...(session ? [session] : []),
      bucket('Claude/GPT models', claude5h, 300, Math.min(resetIn, HOUR)),
      ...(claudeWeekly === null
        ? []
        : [bucket('Claude/GPT models', claudeWeekly, 10_080, resetIn - 3 * HOUR)])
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
  accounts: ['work', 'spent', 'personal', 'stale', 'failed'].map(summary),
  activeAccountId: 'work',
  selectedAccountId: 'work',
  currentAccount: {
    email: 'work@example.test',
    subject: 'work-sub',
    authMethod: 'consumer',
    identityKnown: true
  }
}

const live = reading('work', 'work@example.test', [24, 99], [0, 0], 2 * MINUTE)
const accountUsage: AntigravityAccountUsage[] = [
  { accountId: 'work', email: 'work@example.test', active: true, selected: true, rateLimits: live },
  {
    accountId: 'spent',
    email: 'spent@example.test',
    active: false,
    selected: false,
    rateLimits: reading('spent', 'spent@example.test', [100, 36], [30, 12], 18 * MINUTE)
  },
  {
    accountId: 'personal',
    email: 'personal@example.test',
    active: false,
    selected: false,
    rateLimits: reading('personal', 'personal@example.test', [null, 33], [0, null], 3 * MINUTE)
  },
  {
    accountId: 'stale',
    email: 'stale@example.test',
    active: false,
    selected: false,
    rateLimits: reading('stale', 'stale@example.test', [64, 20], [16, null], 9 * DAY, -2 * DAY)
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

// The current agy login is not saved in Orca, but its live reading still shows quota.
const unsavedState: AntigravityAccountState = {
  accounts: [],
  activeAccountId: null,
  selectedAccountId: null,
  currentAccount: {
    email: 'personal@example.test',
    subject: 'personal-sub',
    authMethod: 'consumer',
    identityKnown: true
  }
}
const unsavedLive: ProviderRateLimits = {
  ...reading('personal', 'personal@example.test', [24, 99], [0, 0], 2 * MINUTE),
  usageMetadata: {
    source: 'cli',
    attemptedSources: ['cli'],
    account: { id: null, email: 'personal@example.test' }
  }
}

export const currentLoginNotSavedWithUsage = defineFixture({
  width: 720,
  render: () => (
    <div className="bg-background p-6">
      <SettingsGroup title="Antigravity">
        <AntigravityAgyAccountRows
          state={unsavedState}
          view={agyAccountView(unsavedState, unsavedLive, [])}
          error={null}
          busy={false}
          windowsHost={false}
          run={() => {}}
        />
      </SettingsGroup>
    </div>
  )
})

export const accountUsageDetails = defineFixture({
  ...savedAccountsWithUsage,
  interact(frame) {
    frame.querySelector<HTMLButtonElement>('button[data-account-card-primary]')?.click()
  }
})
