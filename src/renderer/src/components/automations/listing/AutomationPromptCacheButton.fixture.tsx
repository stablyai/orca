import { defineFixture } from '../../../component-fixtures/component-fixture'
import { stubBots } from '../../../component-fixtures/fixture-bots'
import type { PromptCacheSummary } from '../../../../../shared/agent-usage/prompt-cache/prompt-cache-stats'
import {
  makeAutomation,
  makeAutomationListRow,
  makeBot,
  makeBotAutomation
} from '../automations-page-fixtures'
import { buildAutomationListViewItems } from './automation-list-view'
import { AutomationPromptCacheButton } from './AutomationPromptCacheButton'

const bucket = (runs: number, promptTokens: number, cacheReadTokens: number) => ({
  runs,
  promptTokens,
  cacheReadTokens,
  cacheWriteTokens: 0
})

const cache = (first: number, resumed: number, short = 0): PromptCacheSummary => ({
  first: bucket(3, 300_000, first * 3_000),
  resumed: bucket(resumed ? 4 : 0, resumed ? 480_000 : 0, resumed * 4_800),
  short: bucket(short, short * 20_000, short * 9_000),
  unknownRuns: 0
})

const usage = (promptCache: PromptCacheSummary) => ({
  knownRuns: 3,
  unavailableRuns: 0,
  inputTokens: 0,
  outputTokens: 0,
  cacheTokens: 0,
  reasoningOutputTokens: 0,
  totalTokens: 0,
  estimatedCostUsd: null,
  promptCache
})

const items = buildAutomationListViewItems({
  rows: [
    makeAutomationListRow({
      automation: makeAutomation({ id: 'a-1', name: 'Nightly dependency audit' }),
      usageSummary: usage(cache(58, 0, 2))
    }),
    makeAutomationListRow({
      automation: makeBotAutomation({}, { id: 'a-2', name: 'Triage new issues' }),
      usageSummary: usage(cache(71, 93))
    }),
    makeAutomationListRow({
      automation: makeBotAutomation({}, { id: 'a-3', name: 'Morning digest' }),
      usageSummary: usage(cache(64, 90, 1))
    })
  ],
  externalEntries: []
})

export const open = defineFixture({
  setup: () => stubBots([makeBot()]),
  width: 520,
  render: () => (
    <div className="flex justify-end bg-background p-4 text-foreground">
      <AutomationPromptCacheButton items={items} desktopAliasEnvironmentId={null} />
    </div>
  ),
  interact: async (frame) => {
    frame.querySelector<HTMLButtonElement>('button[aria-label="Prompt cache"]')?.click()
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
})
