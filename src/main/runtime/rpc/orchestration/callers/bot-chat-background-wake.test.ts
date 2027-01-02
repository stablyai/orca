import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeTestBot } from '../../../../bots/core/bot.test-fixture'
import { sessionsOf } from '../../methods/orchestration/messaging/bot-recipient.test-fixture'
import {
  createSessionCallerHarness,
  idOf,
  orchestrationRequest,
  resultOf,
  SESSION_X,
  SESSION_Y,
  type SessionCallerHarness
} from './session.test-fixture'

const hostRef = vi.hoisted((): { current: unknown } => ({ current: null }))
vi.mock(
  '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry',
  () => ({
    getStructuredAgentSessionHost: () => hostRef.current,
    onStructuredAgentSessionHostChanged: () => () => {}
  })
)
vi.mock(
  '../../../../bots/chats/bot-session-tabs',
  async () =>
    (await import('../../methods/orchestration/messaging/bot-recipient.test-fixture'))
      .botSessionTabsMock
)
vi.mock(
  '../../../../bots/chats/bot-chat-session',
  async () =>
    (await import('../../methods/orchestration/messaging/bot-recipient.test-fixture'))
      .botChatSessionMock
)
vi.mock(
  '../../../../bots/chats/bot-chat-mail-hold',
  async () =>
    (await import('../../methods/orchestration/messaging/bot-recipient.test-fixture'))
      .botChatMailHoldMock
)
vi.mock(
  '../../../../bots/chats/bot-chat-status-line',
  async () =>
    (await import('../../methods/orchestration/messaging/bot-recipient.test-fixture'))
      .botChatStatusLineMock
)

// A bot's chat coordinates a Run; a job it left running exits and wakes it at that Run.
describe("a background job's exit wake to the bot chat that started it", () => {
  const docsSessions = sessionsOf.docs
  let h: SessionCallerHarness
  let run: string
  let wakes: string[]

  beforeEach(async () => {
    h = createSessionCallerHarness(hostRef, () => ({ present: true, sessionIds: [SESSION_X] }))
    sessionsOf.docs = [SESSION_X]
    vi.spyOn(h.runtime.parts.bots.records, 'list').mockReturnValue([
      makeTestBot({ id: 'docs', name: 'Docs' })
    ])
    vi.spyOn(h.runtime.parts.bots.records, 'enabled').mockReturnValue(true)
    wakes = []
    vi.spyOn(h.runtime.parts.mail, 'notifyMessageArrived').mockImplementation(
      (to) => void wakes.push(to)
    )
    vi.spyOn(h.runtime.parts.commands.automations, 'listRuns').mockReturnValue([])
    await h.dispatch(
      orchestrationRequest(
        'orchestration.runCreate',
        { objective: 'work' },
        { sessionId: SESSION_X }
      )
    )
    run = `run:${h.db.runs.listRuns().runs.find((entry) => entry.legacy === 0)?.id}`
  })

  afterEach(() => {
    h.close()
    sessionsOf.docs = docsSessions
    vi.restoreAllMocks()
  })

  const wake = (params: Record<string, unknown>, sessionId?: string) =>
    h.dispatch(
      orchestrationRequest(
        'orchestration.send',
        { to: run, type: 'question', subject: 'WAKE: CI (exit 0)', body: 'exit 0', ...params },
        sessionId ? { sessionId } : {}
      )
    )

  it("never lends the wake sender to a chat's mail for anyone else", async () => {
    await h.dispatch(
      orchestrationRequest(
        'orchestration.runCreate',
        { objective: 'other' },
        { sessionId: SESSION_Y }
      )
    )
    const other = h.db.runs
      .listRuns()
      .runs.find((entry) => `run:${entry.id}` !== run && !entry.legacy)
    expect(await wake({ from: 'orca-bg-wake', to: `run:${other?.id}` }, SESSION_X)).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('cannot act as') }
    })
    // Nor to hand its own chat new work.
    expect(await wake({ from: 'orca-bg-wake', type: 'handoff' }, SESSION_X)).toMatchObject({
      ok: false
    })
    expect(wakes).toEqual([])
  })

  it('keeps the bot policy for a paired device claiming the helper name', async () => {
    const response = await h.dispatchStreaming(
      orchestrationRequest('orchestration.send', {
        to: run,
        type: 'question',
        subject: 'WAKE: CI (exit 0)',
        from: 'orca-bg-wake'
      }),
      'device-1'
    )
    expect(h.db.botRequests.getBotRequest(idOf(resultOf(response).message))).toBeDefined()
  })
})
