import { expect, it } from 'vitest'
import {
  BOT_FOLDER_WORKSPACE_ID,
  BOT_RUN_COMPLETED_AT,
  BOT_RUN_STARTED_AT
} from '../claude-usage/claude-usage-automation-attribution.test-fixture'
import { resolveCodexAutomationRunUsage } from './codex-automation-run-attribution'
import {
  BOT_CODEX_FIRST_TURN_AT,
  BOT_CODEX_THREAD_ID,
  botRunCodexUsageState,
  codexUsageStateAccess
} from './codex-automation-run-attribution.test-fixture'
import type { CodexUsagePersistedState } from './types'

function resolveBotChatRunUsage(state: CodexUsagePersistedState) {
  return resolveCodexAutomationRunUsage(
    {
      worktreeId: BOT_FOLDER_WORKSPACE_ID,
      terminalSessionId: null,
      providerSessionId: BOT_CODEX_THREAD_ID,
      startedAt: BOT_RUN_STARTED_AT,
      completedAt: BOT_RUN_COMPLETED_AT
    },
    codexUsageStateAccess(state)
  )
}

it('does not count earlier turns of a reused Codex chat toward a later run', async () => {
  expect(
    await resolveBotChatRunUsage(botRunCodexUsageState(BOT_RUN_STARTED_AT - 60_000))
  ).toMatchObject({ status: 'unavailable', unavailableReason: 'no_matching_session' })
})

it('reports a Codex chat run that spawned subagents as ambiguous rather than undercounting', async () => {
  const subagent = {
    sessionId: '019a8f2e-subagent',
    firstAt: BOT_CODEX_FIRST_TURN_AT,
    lastAt: BOT_RUN_COMPLETED_AT - 30_000
  }
  expect(
    await resolveBotChatRunUsage(botRunCodexUsageState(BOT_CODEX_FIRST_TURN_AT, [subagent]))
  ).toMatchObject({ status: 'unavailable', unavailableReason: 'ambiguous_session' })
})

it("does not let an earlier run's finished chat in the same folder make a run ambiguous", async () => {
  const earlierRun = {
    sessionId: '019a8f2e-earlier-run',
    firstAt: BOT_RUN_STARTED_AT - 120_000,
    lastAt: BOT_RUN_STARTED_AT - 30_000
  }
  expect(
    await resolveBotChatRunUsage(botRunCodexUsageState(BOT_CODEX_FIRST_TURN_AT, [earlierRun]))
  ).toMatchObject({ status: 'known', providerSessionId: BOT_CODEX_THREAD_ID })
})

it('estimates cost from session.modelBreakdown for mixed-model folder workspace runs', async () => {
  const state = botRunCodexUsageState()
  const session = state.sessions[0]
  const baseRow = session.modelBreakdown[0]
  session.hasMixedModels = true
  session.modelBreakdown = [
    {
      ...baseRow,
      modelKey: 'gpt-5.4',
      modelLabel: 'gpt-5.4',
      inputTokens: 1_000_000,
      cachedInputTokens: 200_000,
      outputTokens: 100_000,
      totalTokens: 1_100_000
    },
    {
      ...baseRow,
      modelKey: 'gpt-5.4-mini',
      modelLabel: 'gpt-5.4-mini',
      inputTokens: 500_000,
      cachedInputTokens: 100_000,
      outputTokens: 50_000,
      totalTokens: 550_000
    }
  ]

  // gpt-5.4: (800k * 2.5 + 200k * 0.25 + 100k * 15) / 1e6 = 3.55
  // gpt-5.4-mini: (400k * 0.75 + 100k * 0.075 + 50k * 4.5) / 1e6 = 0.5325
  const result = await resolveBotChatRunUsage(state)
  expect(result).toMatchObject({
    status: 'known',
    model: 'Mixed models',
    estimatedCostSource: 'api_equivalent'
  })
  expect(result.estimatedCostUsd).toBeCloseTo(4.0825, 10)
})

it('marks a mixed-model estimate that leaves out a model without a price', async () => {
  const state = botRunCodexUsageState()
  const session = state.sessions[0]
  const priced = {
    ...session.modelBreakdown[0],
    modelKey: 'gpt-5.4-mini',
    modelLabel: 'gpt-5.4-mini',
    inputTokens: 1_000,
    cachedInputTokens: 0,
    outputTokens: 0,
    totalTokens: 1_000
  }
  const unpriced = { ...priced, modelKey: 'unlisted-model', modelLabel: 'unlisted-model' }
  session.hasMixedModels = true

  session.modelBreakdown = [priced, unpriced]
  const partial = await resolveBotChatRunUsage(state)
  expect(partial).toMatchObject({ estimatedCostUsd: 0.00075, hasUnpricedModels: true })

  session.modelBreakdown = [priced, { ...unpriced, inputTokens: 0, totalTokens: 0 }]
  const complete = await resolveBotChatRunUsage(state)
  expect(complete.estimatedCostUsd).toBe(0.00075)
  expect(complete).not.toHaveProperty('hasUnpricedModels')
})
