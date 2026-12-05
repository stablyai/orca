import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { serializeClaudeUsageReport } from '../claude-usage/persisted-usage-report'
import {
  BOT_CLAUDE_SESSION_ID,
  BOT_FOLDER_WORKSPACE_ID,
  BOT_RUN_COMPLETED_AT,
  BOT_RUN_STARTED_AT,
  botRunClaudeUsageState
} from '../claude-usage/claude-usage-automation-attribution.test-fixture'
import { createTestUsageStoreHost } from '../usage/usage-store-host-test-fixture'
import { createUsageService } from './usage-service'

const dirs: string[] = []

afterEach(() => {
  vi.useRealTimers()
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

it("keeps a chat run's provider session id through the automation usage request", async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-03T11:06:00.000Z') })
  const dir = mkdtempSync(join(tmpdir(), 'orca-usage-service-'))
  dirs.push(dir)
  writeFileSync(
    join(dir, 'orca-claude-usage.json'),
    serializeClaudeUsageReport(botRunClaudeUsageState())
  )
  const service = createUsageService(createTestUsageStoreHost({ userDataPath: dir }))

  const usage = await service.invoke(
    'claudeUsage:getAutomationRunUsage',
    {
      worktreeId: BOT_FOLDER_WORKSPACE_ID,
      terminalSessionId: null,
      providerSessionId: BOT_CLAUDE_SESSION_ID,
      startedAt: BOT_RUN_STARTED_AT,
      completedAt: BOT_RUN_COMPLETED_AT
    },
    true
  )
  await service.stop()

  expect(usage).toMatchObject({
    status: 'known',
    providerSessionId: BOT_CLAUDE_SESSION_ID,
    totalTokens: 1500
  })
})
