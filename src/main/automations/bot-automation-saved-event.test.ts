import { closeTestStores, testState } from '../persistence/persistence-test-harness'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { AutomationRunEvent } from '../../shared/automation-event-triggers'
import { EVENT_ONLY_SCHEDULE } from '../../shared/automation-event-triggers'
import type { Bot } from '../../shared/bot-types'
import { AGENT_HOME, bot, storeWith } from './automation-launch.test-fixture'
import { AutomationService } from './automation-service'
import {
  AutomationRetryableStartError,
  type AutomationBotLauncher
} from './launch/automation-launch'

vi.mock('electron', () => ({ app: { getPath: () => testState.dir } }))

const MINUTE = 60_000
const START = Date.parse('2026-12-09T08:00:30Z')

const commentIn = (repo: string): AutomationRunEvent => ({
  triggerId: 'rule-1',
  source: 'github',
  event: 'comment',
  key: `${repo}:${Date.now()}`,
  subject: `${repo}#5`,
  occurredAt: Date.now()
})
const limitedTo = (...repos: string[]): Bot => ({
  ...bot,
  github: { repos: repos.map((fullName) => ({ fullName })) }
})

/** A one-hour wait whose start on an acme/api event has failed `tries` times for a passing reason. */
async function waitWithFailedStarts(tries: number) {
  const { store, automation } = await storeWith({
    ...EVENT_ONLY_SCHEDULE,
    bot: { botId: bot.id, runsIn: 'chat', resultsTo: 'chat' },
    on: [{ id: 'rule-1', source: 'github', event: 'comment' }],
    once: { by: START + 60 * MINUTE }
  })
  const event = commentIn('acme/api')
  for (let i = 0; i < tries; i++) {
    const run = store.createAutomationRun(automation, event.occurredAt, 'event', event)
    store.updateAutomationRun({
      runId: run.id,
      status: 'dispatch_failed',
      notStarted: true,
      retryableStartFailure: true,
      error: 'unreachable'
    })
  }
  const started: string[] = []
  const failures: Error[] = []
  const botDispatcher: AutomationBotLauncher = async ({ run }) => {
    started.push(run.event?.subject ?? 'deadline')
    const failure = failures.shift()
    if (failure) {
      throw failure
    }
    return {
      sessionKind: 'chat',
      chatSessionId: 'home-chat',
      workspaceId: AGENT_HOME.id,
      terminalSessionId: null,
      completion: new Promise(() => {})
    }
  }
  const service = new AutomationService(store, { botDispatcher })
  const saveBot = (saved: Bot) => vi.spyOn(store, 'getBots').mockReturnValue([saved])
  // Each tick is awaited in real time too: the dispatch module loads lazily.
  const pass = async (minutes: number) => {
    for (let i = 0; i < minutes; i++) {
      await vi.advanceTimersByTimeAsync(MINUTE)
      await new Promise((resolve) => setImmediate(resolve))
    }
  }
  return { store, automation, service, started, failures, saveBot, pass }
}

describe('a saved GitHub event of a bot limited to some repositories', () => {
  let service: AutomationService | undefined

  beforeEach(async () => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-saved-event-'))
    await import('./dispatch/automation-dispatch-request')
    vi.useFakeTimers({ now: START, toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval'] })
  })

  afterEach(async () => {
    service?.stop()
    await closeTestStores()
    vi.useRealTimers()
    vi.restoreAllMocks()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it.each([
    ['every repository', { ...bot, github: {} }],
    ['the repository it happened in', limitedTo('acme/api')]
  ])('retries the start of a wait while the bot listens to %s', async (_name, saved) => {
    const wait = await waitWithFailedStarts(1)
    service = wait.service
    wait.saveBot(saved)
    service.start()
    await wait.pass(3)
    expect(wait.started).toEqual(['acme/api#5'])
  })

  it('never retries it once the repository is taken off, and the deadline still comes with its own tries', async () => {
    const wait = await waitWithFailedStarts(4)
    service = wait.service
    wait.saveBot(limitedTo('acme/web'))
    service.start()
    await wait.pass(58)
    expect(wait.started).toEqual([])
    wait.failures.push(new AutomationRetryableStartError('unreachable'))
    await wait.pass(10)
    expect(wait.started).toEqual(['deadline', 'deadline'])
  })

  it('lets a newer event the bot takes start the wait instead', async () => {
    const wait = await waitWithFailedStarts(1)
    service = wait.service
    wait.saveBot(limitedTo('acme/web'))
    await service.runForEvent(wait.automation.id, commentIn('acme/web'))
    expect(wait.started).toEqual(['acme/web#5'])
  })

  it('retries it again when the repository is put back before the deadline', async () => {
    const wait = await waitWithFailedStarts(1)
    service = wait.service
    wait.saveBot(limitedTo('acme/web'))
    service.start()
    await wait.pass(5)
    wait.saveBot(limitedTo('acme/web', 'acme/api'))
    await wait.pass(2)
    expect(wait.started).toEqual(['acme/api#5'])
  })

  it('starts no run whose repository was taken off after the run was made, and leaves the wait waiting', async () => {
    const wait = await waitWithFailedStarts(0)
    service = wait.service
    wait.saveBot(limitedTo('acme/web'))
    const run = await service.runForEvent(wait.automation.id, commentIn('acme/api'))
    expect(run?.status).toBe('skipped_unavailable')
    await service.runForEvent(wait.automation.id, commentIn('acme/web'))
    expect(wait.started).toEqual(['acme/web#5'])
  })
})
