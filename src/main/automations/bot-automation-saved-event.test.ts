import { closeTestStores, testState } from '../persistence/persistence-test-harness'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { AutomationRunEvent } from '#shared/automation-event-triggers'
import { EVENT_ONLY_SCHEDULE } from '#shared/automation-event-triggers'
import type { Bot } from '#shared/bot-types'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { installRuntimeAutomations } from '../runtime/integrations/automations/runtime-automation-command-surface'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { BOT_RUN_SEND_AGAIN_METHOD } from '../runtime/rpc/methods/bots/work/run-send-again'
import { AGENT_HOME, bot, storeWith } from './automation-launch.test-fixture'
import { AutomationService } from './automation-service'
import {
  AutomationRetryableStartError,
  type AutomationBotLauncher
} from './launch/automation-launch'

vi.mock('electron', () => ({ app: { getPath: () => testState.dir } }))

const MINUTE = 60_000
const START = Date.parse('2026-12-09T08:00:30Z')

let eventCount = 0
const commentIn = (repo: string): AutomationRunEvent => ({
  triggerId: 'rule-1',
  source: 'github',
  event: 'comment',
  key: `event-${eventCount++}`,
  subject: `${repo}#5`,
  occurredAt: Date.now()
})
const limitedTo = (...repos: string[]): Bot => ({
  ...bot,
  github: { repos: repos.map((fullName) => ({ fullName })) }
})

/** A wait whose start on an acme/api event has failed `tries` times for a passing reason. */
async function waitWithFailedStarts(tries: number, deadlineInMinutes = 60) {
  const { store, automation } = await storeWith({
    ...EVENT_ONLY_SCHEDULE,
    bot: { botId: bot.id, runsIn: 'chat', resultsTo: 'chat' },
    on: [{ id: 'rule-1', source: 'github', event: 'comment' }],
    once: { by: START + deadlineInMinutes * MINUTE }
  })
  const event = commentIn('acme/api')
  for (let i = 0; i < tries; i++) {
    const run = store.parts.automations.createAutomationRun(
      automation,
      event.occurredAt,
      'event',
      event
    )
    store.parts.automations.updateAutomationRun({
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
  service.once = {
    expire: async () => {},
    remove: async (id) => store.deleteAutomation(id)
  }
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

/** The owner's Send again on a wait's first run, from its Couldn't start card, up to spending its one try. */
function sendAgainFrom({
  store,
  automation
}: Pick<Awaited<ReturnType<typeof waitWithFailedStarts>>, 'store' | 'automation'>) {
  const runId = store.listAutomationRuns(automation.id)[0]!.id
  const card = {
    kind: 'automation-run-not-started',
    run: {
      runId,
      automation: { id: automation.id, name: automation.name, bot: automation.bot },
      trigger: 'event',
      event: { source: 'github', event: 'comment', occurredAt: START, place: 'acme/api#5' },
      instructionsLength: 0
    },
    actsFor: [],
    error: 'unreachable',
    text: 'Look',
    at: START
  }
  const journal = {
    reads: { runMentions: async () => ({ items: [{ body: card }], sent: [] }) },
    queuedMessages: { list: async () => [] }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only these journal reads are used.
  setStructuredAgentSessionHost({
    conversation: async () => ({ journal })
  } as unknown as StructuredAgentSessionHost)
  // Already spent, so an allowed one stops there and sends nothing.
  const claimBotRunResend = vi.fn(() => false)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the method reads only these members before it sends.
  const runtime = {
    bots: { assertEnabled: () => {}, list: () => store.getBots() },
    ensureStructuredAgentSessionHost: async () => {},
    getOrchestrationDb: () => ({ botRunResends: { claimBotRunResend } }),
    notifyAutomationsChanged: () => {},
    servesWithoutWindow: () => false
  } as unknown as OrcaRuntimeService & Parameters<typeof installRuntimeAutomations>[0]
  installRuntimeAutomations(runtime, store)
  const sendAgain = () =>
    BOT_RUN_SEND_AGAIN_METHOD.handler(
      { botId: bot.id, sessionId: 'home-chat', runId },
      { caller: { kind: 'desktop' }, runtime }
    )
  return { runtime, claimBotRunResend, sendAgain }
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
    setStructuredAgentSessionHost(null)
    await closeTestStores()
    vi.useRealTimers()
    vi.restoreAllMocks()
    rmSync(testState.dir, { recursive: true, force: true })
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

  it('runs at the deadline on time, not after the next try of an event it no longer takes', async () => {
    const wait = await waitWithFailedStarts(4, 10)
    service = wait.service
    wait.saveBot(limitedTo('acme/web'))
    service.start()
    await wait.pass(12)
    expect(wait.started).toEqual(['deadline'])
  })

  it('retries it while the bot listens there, also when the repository is put back before the deadline', async () => {
    const wait = await waitWithFailedStarts(1)
    service = wait.service
    wait.saveBot(limitedTo('acme/web'))
    service.start()
    await wait.pass(5)
    expect(wait.started).toEqual([])
    wait.saveBot(limitedTo('acme/web', 'acme/api'))
    await wait.pass(2)
    expect(wait.started).toEqual(['acme/api#5'])
  })

  it('starts no run whose repository was taken off after it was made, and lets a newer event start the wait', async () => {
    const wait = await waitWithFailedStarts(1)
    service = wait.service
    wait.saveBot(limitedTo('acme/web'))
    const run = await service.runForEvent(wait.automation.id, commentIn('acme/api'))
    expect(run?.status).toBe('skipped_unavailable')
    await service.runForEvent(wait.automation.id, commentIn('acme/web'))
    expect(wait.started).toEqual(['acme/web#5'])
  })

  it('keeps the wait when a newer event of the same second fails its first start', async () => {
    const wait = await waitWithFailedStarts(4, 10)
    service = wait.service
    wait.saveBot(limitedTo('acme/web'))
    service.start()
    wait.failures.push(new AutomationRetryableStartError('unreachable'))
    await service.runForEvent(wait.automation.id, commentIn('acme/web'))
    await wait.pass(3)
    expect(wait.started).toEqual(['acme/web#5', 'acme/web#5'])
  })

  it("sends an ended wait's run again from its card, and spends no try on a repository taken off", async () => {
    const wait = await waitWithFailedStarts(1)
    const { runtime, claimBotRunResend, sendAgain } = sendAgainFrom(wait)
    wait.saveBot(limitedTo('acme/web'))
    await expect(sendAgain()).rejects.toThrow('acme/api')
    await runtime.removeEndedWait(wait.automation.id)
    expect(wait.store.listAutomationRuns()).toEqual([])
    await expect(sendAgain()).rejects.toThrow('acme/api')
    expect(claimBotRunResend).not.toHaveBeenCalled()
    for (const saved of [bot, limitedTo('acme/api')]) {
      wait.saveBot(saved)
      await expect(sendAgain()).rejects.toThrow('already sent again')
    }
    expect(claimBotRunResend).toHaveBeenCalledTimes(2)
  })
})
