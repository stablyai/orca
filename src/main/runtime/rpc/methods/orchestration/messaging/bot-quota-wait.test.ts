import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import * as quota from '../../../../../bots/bot-quota-reading'
import { tickBotQuotaWaits } from '../../../../../bots/bot-quota-wait-tick'
import {
  parseAntigravityUsageEnvelope,
  projectAntigravityUsageLimits
} from '../../../../../rate-limits/providers/antigravity/antigravity-usage-response'
import { caller, DOCS_CHAT, setupBotMail, withChat } from './bot-recipient.test-fixture'
import type * as Routing from './recipient-routing'
import { OrchestrationStructuredMailboxPointerDelivery } from '../../../../orchestration/mailbox/structured-pointer/structured-mailbox-pointer-delivery'
import { mailboxLayoutStore } from '../../../../orchestration/mailbox/terminal-pointer/orchestration-mailbox-layout-store.test-fixture'
import * as accountHost from '../../../../../antigravity/native-account-host'
import {
  credential,
  harness as accountHarness
} from '../../../../../antigravity/native-account-test-fixtures'
import { createAntigravityAccountUsageRecorderForService } from '../../../../../rate-limits/providers/antigravity/antigravity-account-usage'
import * as usageFetcher from '../../../../../rate-limits/providers/antigravity/antigravity-usage-fetcher'
import { RateLimitService } from '../../../../../rate-limits/service/rate-limit-service'

vi.mock(
  '../../../../../bots/bot-session-tabs',
  async () => (await import('./bot-recipient.test-fixture')).botSessionTabsMock
)
vi.mock(
  '../../../../../bots/bot-chat-session',
  async () => (await import('./bot-recipient.test-fixture')).botChatSessionMock
)
vi.mock(
  '../../../../../bots/bot-chat-mail-hold',
  async () => (await import('./bot-recipient.test-fixture')).botChatMailHoldMock
)
vi.mock(
  '../../../../../bots/bot-chat-status-line',
  async () => (await import('./bot-recipient.test-fixture')).botChatStatusLineMock
)
vi.mock('./recipient-routing', async (original) =>
  (await import('./bot-recipient.test-fixture')).recipientRoutingMock(
    await original<typeof Routing>()
  )
)

const harness = createOrchestrationRpcHarness()
const dir = mkdtempSync(join(tmpdir(), 'quota-wait-'))
afterEach(() => {
  harness.cleanup()
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

it('wakes the registering chat after a matching recovery and admits its saved handoff once across reopen', async () => {
  const mail = setupBotMail(harness, join(dir, 'mail.db'))
  const target = mail.bots[1]!
  target.agent = 'antigravity'
  target.launch = { model: 'gemini-4-neon' }
  const origin = caller('55555555-5555-4555-8555-555555555555')
  const context = { runtime: mail.runtime, orchestrationCaller: origin }
  const call = (params: Record<string, unknown>) =>
    harness.call('orchestration.botQuotaWait', params, context)
  let now = Date.UTC(2026, 11, 8) + 900
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  let observationDelay = 0
  let account = 'first'
  let five = 1
  let weekly: number | null = 1
  const bucket = (id: string, window: string, remaining_fraction: number | null) => ({
    id,
    window,
    remaining_fraction,
    reset_time: new Date(now).toISOString()
  })
  vi.spyOn(quota, 'readBotQuotaSample').mockImplementation(async () => {
    const parsed = parseAntigravityUsageEnvelope({
      status: 'SUCCESS',
      command: {
        name: 'usage',
        data: {
          groups: [
            {
              name: 'Gemini Models',
              buckets: [bucket('gemini-5h', '5h', five), bucket('gemini-weekly', 'weekly', weekly)]
            },
            { name: 'Third party', buckets: [bucket('3p-5h', '5h', 0)] }
          ]
        }
      }
    })!
    return quota.geminiQuotaSample(
      account,
      projectAntigravityUsageLimits(parsed, now - observationDelay)
    )
  })
  const prompt = 'Review the new parser.'
  const old = await mail.sent(origin.sessionId, { to: 'bot:Docs', type: 'handoff', body: prompt })
  mail.db.db
    .prepare("UPDATE messages SET created_at=datetime(?, 'unixepoch') WHERE id=?")
    .run(Math.floor((now - 800) / 1000), old.message.id)
  const result = await call({ bot: 'Docs', prompt })
  expect(result).toMatchObject({ state: 'armed' })
  if (!result || typeof result !== 'object' || !('id' in result) || typeof result.id !== 'string') {
    throw new Error('Expected a saved wait id')
  }
  const id = result.id
  expect(await call({ bot: target.id, prompt })).toEqual(result)
  mail.db.recordBotRequestOutcome(old.message.id, 'unanswered')
  mail.db.db
    .prepare(
      "UPDATE bot_request_outcomes SET recorded_at=datetime(?, 'unixepoch') WHERE message_id=?"
    )
    .run(now / 1000 + 60, old.message.id)
  const tick = async () => {
    now += 300_001
    await tickBotQuotaWaits(mail.runtime, now)
  }
  five = 0.001
  await tick()
  five = 1
  await tick()
  expect(mail.db.getAllMessagesForHandle(origin.address)).toHaveLength(0)
  five = 0
  await tick()
  let db = harness.reopenDatabase()
  const turns: string[] = []
  const delivered = Promise.withResolvers<void>()
  const lane = new OrchestrationStructuredMailboxPointerDelivery({
    getDb: () => db,
    getMessageWaiters: () => undefined,
    resolveStructuredTarget: (mailbox) =>
      mailbox === origin.address ? { sessionId: origin.sessionId, dispatchId: null } : null,
    getCliCommand: () => 'orca',
    senderSnapshot: () => ({ name: 'Orca', agent: null }),
    host: {
      idle: async () => true,
      currentFence: () => 1,
      watchJournal: () => () => {},
      wakeQueue: () => {},
      withdraw: async () => ({ kind: 'absent' }),
      observe: async () => ({ kind: turns.length ? 'accepted' : 'absent' }),
      send: async (input) => {
        expect(input.sessionId).toBe(origin.sessionId)
        turns.push(
          input.body.blocks.map((block) => (block.type === 'text' ? block.text : '')).join(' ')
        )
        input.admitted?.()
        return { kind: 'sent', state: 'accepted' }
      }
    }
  })
  account = 'other'
  five = 1
  await tick()
  account = 'first'
  target.launch.model = 'claude-opus'
  await tick()
  target.launch.model = 'gemini-4-neon'
  weekly = 0
  await tick()
  weekly = null
  await tick()
  expect(db.getAllMessagesForHandle(origin.address)).toHaveLength(0)
  weekly = 1
  observationDelay = 10 * 60 * 60_000
  await tick()
  observationDelay = 0
  vi.mocked(quota.readBotQuotaSample).mockResolvedValueOnce(null)
  await tick()
  vi.spyOn(quota, 'botCanTakeQuotaHandoff').mockResolvedValueOnce(false)
  await tick()
  expect(db.getAllMessagesForHandle(origin.address)).toHaveLength(0)
  await tick()
  db = harness.reopenDatabase()
  vi.mocked(mail.runtime.notifyMessageArrived).mockImplementation((mailbox) => {
    if (mailbox === origin.address) {
      lane.deliverForHandle(mailbox, undefined, delivered.resolve)
    }
  })
  await tick()
  expect(db.getAllMessagesForHandle(origin.address)).toMatchObject([
    { to_handle: origin.address, type: 'handoff', body: expect.stringContaining(id) }
  ])
  await expect(
    harness.call(
      'orchestration.botQuotaWait',
      { resume: id },
      { ...context, orchestrationCaller: caller(DOCS_CHAT) }
    )
  ).rejects.toThrow()
  await delivered.promise
  await tick()
  expect(turns).toEqual([expect.stringContaining(prompt)])
  const resume = turns[0]?.match(/--resume ([a-f0-9-]+)/)?.[1]
  expect(resume).toBe(id)
  await expect(call({ resume })).resolves.toMatchObject({ state: 'sent' })
  await expect(call({ resume: id })).resolves.toMatchObject({ state: 'sent' })
  expect(
    db
      .listUnreadBotRequests(target.id)
      .map(({ message }) => [message.from_handle, message.to_handle, message.body])
  ).toEqual([[origin.address, `orca_session_id:${DOCS_CHAT}`, prompt]])
  expect(await call({ bot: 'Docs', prompt })).toMatchObject({
    id: expect.not.stringMatching(id),
    state: 'armed'
  })
})

it('rejects quota read under a different login even when the login switches back before sampling', async () => {
  const first = credential('first')
  const accounts = accountHarness(first)
  vi.spyOn(accountHost, 'getAntigravityAccountService').mockResolvedValue(accounts.service)
  const rates = new RateLimitService()
  const recorder = createAntigravityAccountUsageRecorderForService(accounts.service)
  rates.setAntigravityAccountUsageRecorder({
    ...recorder,
    async readSnapshot(target, signal) {
      accounts.setNative(credential('second', 2))
      return recorder.readSnapshot(target, signal)
    },
    async finish(...args) {
      const result = await recorder.finish(...args)
      accounts.setNative(first)
      return result
    }
  })
  vi.spyOn(usageFetcher, 'fetchAntigravityRateLimits').mockImplementation(async () => ({
    provider: 'antigravity',
    session: null,
    weekly: null,
    buckets: [
      {
        id: 'gemini-5h',
        name: 'Gemini Models',
        windowMinutes: 300,
        usedPercent: 0,
        resetsAt: null,
        resetDescription: null,
        exhausted: false
      }
    ],
    updatedAt: Date.now(),
    error: null,
    status: 'ok'
  }))
  const { runtime } = harness.setup(false, mailboxLayoutStore())
  vi.spyOn(runtime, 'getUsageRateLimits').mockReturnValue(rates)
  await expect(quota.readBotQuotaSample(runtime)).resolves.toBeNull()

  rates.setAntigravityAccountUsageRecorder(recorder)
  await expect(quota.readBotQuotaSample(runtime)).resolves.toMatchObject({
    spent: false,
    available: true
  })
})

it('suppresses an unanswered handoff sent after registration in the same second', async () => {
  const mail = setupBotMail(harness)
  const target = mail.bots[1]!
  target.agent = 'antigravity'
  target.launch = { model: 'gemini-4-neon' }
  const origin = caller('55555555-5555-4555-8555-555555555555')
  const context = { runtime: mail.runtime, orchestrationCaller: origin }
  const call = (params: Record<string, unknown>) =>
    harness.call('orchestration.botQuotaWait', params, context)
  let now = Date.UTC(2026, 11, 8) + 100
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  const reading = vi.spyOn(quota, 'readBotQuotaSample').mockResolvedValue({
    account: 'same-login',
    at: now,
    spent: true,
    available: false
  })
  const prompt = 'Review the evidence.'
  const wait = await call({ bot: 'Docs', prompt })
  expect(wait).toMatchObject({ state: 'limited' })
  if (!wait || typeof wait !== 'object' || !('id' in wait) || typeof wait.id !== 'string') {
    throw new Error('Expected a saved wait id')
  }

  now += 800
  const sent = await mail.sent(origin.sessionId, { to: 'bot:Docs', type: 'handoff', body: prompt })
  mail.db.db
    .prepare("UPDATE messages SET created_at=datetime(?, 'unixepoch') WHERE id=?")
    .run(Math.floor(now / 1000), sent.message.id)
  mail.db.recordBotRequestOutcome(sent.message.id, 'unanswered')

  now += 300_001
  reading.mockResolvedValue({ account: 'same-login', at: now, spent: false, available: true })
  await tickBotQuotaWaits(mail.runtime, now)
  await expect(call({ resume: wait.id })).resolves.toEqual({
    id: wait.id,
    state: 'already-handed-off'
  })
  expect(mail.db.getAllMessagesForHandle(`orca_session_id:${DOCS_CHAT}`)).toHaveLength(1)
})

it.each([
  { when: 'before resume', replyTo: 'matching handoff', state: 'already-handed-off' },
  { when: 'before resume', replyTo: 'unrelated handoff', state: 'sent' },
  { when: 'during admission', replyTo: 'matching handoff', state: 'already-handed-off' },
  { when: 'during admission', replyTo: 'unrelated handoff', state: 'sent' },
  { when: 'during admission', replyTo: 'neither handoff', state: 'sent' },
  { when: 'during legacy admission', replyTo: 'matching handoff', state: 'already-handed-off' }
])('resumes a wait with a late reply to $replyTo $when', async ({ when, replyTo, state }) => {
  const mail = setupBotMail(harness)
  const target = mail.bots[1]!
  target.agent = 'antigravity'
  target.launch = { model: 'gemini-4-neon' }
  const origin = caller('55555555-5555-4555-8555-555555555555')
  const context = { runtime: mail.runtime, orchestrationCaller: origin }
  const prompt = 'Review the evidence.'
  const handoff = await mail.sent(origin.sessionId, {
    to: 'bot:Docs',
    type: 'handoff',
    body: prompt
  })
  const other = await mail.sent(origin.sessionId, {
    to: 'bot:Docs',
    type: 'handoff',
    body: 'Summarize a different report.',
    threadId: handoff.message.id
  })
  const initialOutcomeAt = '2026-12-08 11:59:00'
  for (const id of [handoff.message.id, other.message.id]) {
    mail.db.recordBotRequestOutcome(id, 'unanswered')
    mail.db.db
      .prepare('UPDATE bot_request_outcomes SET recorded_at=? WHERE message_id=?')
      .run(initialOutcomeAt, id)
    mail.db.db.prepare('UPDATE messages SET created_at=? WHERE id=?').run(initialOutcomeAt, id)
  }
  if (replyTo === 'unrelated handoff') {
    await mail.reply(DOCS_CHAT, { id: handoff.message.id, body: 'Previous work is complete.' })
  }

  let now = Date.UTC(2026, 11, 8, 12)
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  const reading = vi.spyOn(quota, 'readBotQuotaSample').mockResolvedValue({
    account: 'same-login',
    at: now,
    spent: true,
    available: false
  })
  const wait = await harness.call('orchestration.botQuotaWait', { bot: 'Docs', prompt }, context)
  if (!wait || typeof wait !== 'object' || !('id' in wait) || typeof wait.id !== 'string') {
    throw new Error('Expected a saved wait id')
  }
  const id = wait.id
  if (when === 'during legacy admission') {
    mail.db.db
      .prepare('UPDATE bot_quota_waits SET registered_after_sequence=NULL WHERE id=?')
      .run(id)
  }

  const reply = async () => {
    if (replyTo === 'neither handoff') {
      return
    }
    const answered = replyTo === 'matching handoff' ? handoff : other
    await mail.reply(DOCS_CHAT, { id: answered.message.id, body: 'The work is complete.' })
    mail.db.db
      .prepare("UPDATE messages SET created_at=datetime(?, 'unixepoch') WHERE reply_to=?")
      .run(Math.floor(now / 1000), answered.message.id)
    expect(
      mail.db.db
        .prepare('SELECT outcome, recorded_at FROM bot_request_outcomes WHERE message_id=?')
        .get(answered.message.id)
    ).toEqual({ outcome: 'answered', recorded_at: initialOutcomeAt })
  }
  if (when === 'before resume') {
    await reply()
  }
  now += 300_001
  reading.mockResolvedValue({ account: 'same-login', at: now, spent: false, available: true })
  await tickBotQuotaWaits(mail.runtime, now)

  const resume = () => harness.call('orchestration.botQuotaWait', { resume: id }, context)
  const docsAddress = `orca_session_id:${DOCS_CHAT}`
  const handoffs = () =>
    mail.db.getAllMessagesForHandle(docsAddress).filter((message) => message.body === prompt)
  const requestCount = () =>
    mail.db.db.prepare('SELECT COUNT(*) AS count FROM bot_requests').get()?.count
  const requestsBefore = requestCount()
  const notify = vi.mocked(mail.runtime.notifyMessageArrived)
  notify.mockClear()

  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  if (when !== 'before resume') {
    withChat.mockImplementationOnce(async (_bot, _owner, work) => {
      entered.resolve()
      await release.promise
      return work(DOCS_CHAT)
    })
  }
  const pending = resume()
  if (when !== 'before resume') {
    try {
      await Promise.race([
        entered.promise,
        pending.then(() => {
          throw new Error('Resume finished before reaching admission')
        })
      ])
      await reply()
    } finally {
      release.resolve()
    }
  }
  const result = await pending
  const sent = state === 'sent' ? 1 : 0
  const delivery = () => ({
    messages: handoffs().length,
    requests: requestCount(),
    notifications: notify.mock.calls.filter(([to]) => to === docsAddress).length
  })
  expect({ result, ...delivery() }).toMatchObject({
    result: { id, state },
    messages: 1 + sent,
    requests: Number(requestsBefore) + sent,
    notifications: sent
  })
  await expect(resume()).resolves.toEqual({ id, state: 'sent' })
  expect(delivery()).toEqual({
    messages: 1 + sent,
    requests: Number(requestsBefore) + sent,
    notifications: sent
  })
})
