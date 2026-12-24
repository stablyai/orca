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
import { ClaudeUsageStore } from '../claude-usage/store'
import { museUsageProvider } from '../muse-usage/muse-usage-provider'
import type { MuseUsageDailyAggregate } from '../muse-usage/types'
import { createUsageService } from './usage-service'

const dirs: string[] = []

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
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

it('answers no spend when tracking is turned off while the spend read scans', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-usage-service-'))
  dirs.push(dir)
  writeFileSync(
    join(dir, 'orca-claude-usage.json'),
    serializeClaudeUsageReport(botRunClaudeUsageState())
  )
  const refresh = ClaudeUsageStore.prototype.refresh
  vi.spyOn(ClaudeUsageStore.prototype, 'refresh').mockImplementation(async function (
    this: ClaudeUsageStore,
    force
  ) {
    const state = await refresh.call(this, force)
    await this.setEnabled(false)
    return state
  })
  const service = createUsageService(createTestUsageStoreHost({ userDataPath: dir }))

  expect(await service.invoke('claudeUsage:getApiSpend', undefined, false)).toBeNull()
  await service.stop()
})

function museDay(day: string, totalTokens: number): MuseUsageDailyAggregate {
  return {
    day,
    model: null,
    projectKey: 'p',
    projectLabel: 'p',
    repoId: null,
    worktreeId: null,
    eventCount: 1,
    inputTokens: totalTokens,
    cachedInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
    totalTokens
  }
}

it('never answers zero spend for a day no scan has covered', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 5, 11, 12) })
  const dir = mkdtempSync(join(tmpdir(), 'orca-usage-service-'))
  dirs.push(dir)
  const scan = vi.spyOn(museUsageProvider, 'scan').mockRejectedValue(new Error('scan failed'))
  const service = createUsageService(createTestUsageStoreHost({ userDataPath: dir }))
  const spend = () => service.invoke('museUsage:getApiSpend', undefined, false)
  await service.invoke('museUsage:setEnabled', { enabled: true }, false)

  await expect(spend()).rejects.toThrow()
  scan.mockResolvedValue({ sessions: [], dailyAggregates: [] })
  expect(await spend()).toMatchObject({ day: '2026-06-11', tokens: 0 })

  scan.mockRejectedValue(new Error('scan failed'))
  vi.setSystemTime(new Date(2026, 5, 11, 14))
  expect(await spend()).toMatchObject({ day: '2026-06-11', tokens: 0 })
  vi.setSystemTime(new Date(2026, 5, 12, 9))
  await expect(spend()).rejects.toThrow()
  await service.stop()
})

it("leaves out the next day's tokens after the clock moves back over midnight", async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 5, 12, 0, 1) })
  const dir = mkdtempSync(join(tmpdir(), 'orca-usage-service-'))
  dirs.push(dir)
  vi.spyOn(museUsageProvider, 'scan').mockResolvedValue({
    sessions: [],
    dailyAggregates: [
      museDay('2026-06-10', 7),
      museDay('2026-06-11', 100),
      museDay('2026-06-12', 40)
    ]
  })
  const service = createUsageService(createTestUsageStoreHost({ userDataPath: dir }))
  const spend = () => service.invoke('museUsage:getApiSpend', undefined, false)
  await service.invoke('museUsage:setEnabled', { enabled: true }, false)

  expect(await spend()).toMatchObject({ day: '2026-06-12', tokens: 40 })
  vi.setSystemTime(new Date(2026, 5, 11, 23, 59))
  expect(await spend()).toMatchObject({ day: '2026-06-11', tokens: 100 })
  await service.stop()
})
