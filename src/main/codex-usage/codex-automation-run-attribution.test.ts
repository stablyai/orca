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
