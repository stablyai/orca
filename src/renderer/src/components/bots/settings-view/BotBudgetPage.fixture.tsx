import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { BotDailyBudgetStatus } from '../../../../../shared/bots/bot-daily-budget'
import { BotBudgetPolicyForm, BotBudgetStatus } from './BotBudgetPage'

const status: BotDailyBudgetStatus = {
  botId: 'budget-bot',
  policy: {
    botId: 'budget-bot',
    enabled: true,
    limitMicrousd: 10_000_000,
    timezone: 'America/Sao_Paulo',
    revision: 1
  },
  basis: 'estimated_api_equivalent_usd',
  reason: 'available',
  usedMicrousd: 6_123_456,
  unpricedEvents: 0,
  incompleteTurns: 0,
  coverageStartedAt: Date.parse('2026-12-07T18:00:00Z'),
  dayStartsAt: Date.parse('2026-12-09T03:00:00Z'),
  resetsAt: Date.parse('2026-12-10T03:00:00Z'),
  observedAt: Date.parse('2026-12-09T20:00:00Z')
}

function BudgetFixture({ value }: { value: BotDailyBudgetStatus }) {
  return (
    <div className="@container/settings-view flex flex-col gap-4 p-4">
      <BotBudgetStatus status={value} />
      <BotBudgetPolicyForm status={value} save={async () => {}} />
    </div>
  )
}

export const configured = defineFixture({
  width: 680,
  render: () => <BudgetFixture value={status} />
})
export const unavailableNarrow = defineFixture({
  width: 320,
  render: () => (
    <BudgetFixture
      value={{ ...status, reason: 'accounting_unavailable', unpricedEvents: 2, incompleteTurns: 1 }}
    />
  )
})
export const firstSetup = defineFixture({
  width: 360,
  render: () => (
    <BudgetFixture
      value={{ ...status, policy: null, reason: 'disabled', dayStartsAt: null, resetsAt: null }}
    />
  )
})

export const invalidLimit = defineFixture({
  ...firstSetup,
  interact: (frame) => {
    frame.querySelector<HTMLButtonElement>('button[type="submit"]')?.click()
  }
})

export const correctedLimit = defineFixture({
  ...firstSetup,
  interact: async (frame) => {
    frame.querySelector<HTMLButtonElement>('button[type="submit"]')?.click()
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    const input = frame.querySelector<HTMLInputElement>('input[inputmode="decimal"]')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, '1')
    input?.dispatchEvent(new Event('input', { bubbles: true }))
  }
})

export const maxLimit = defineFixture({
  width: 680,
  render: () => (
    <BudgetFixture
      value={{ ...status, policy: { ...status.policy!, limitMicrousd: 9_007_199_254_740_991 } }}
    />
  )
})
