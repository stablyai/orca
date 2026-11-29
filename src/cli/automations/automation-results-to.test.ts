import { afterEach, describe, expect, it, vi } from 'vitest'
import { COMMAND_SPECS } from '../specs/index'
import { normalizeCommandPositionals, parseArgs } from '../arguments/args'
import { specPaths } from '../discovery/command-spec'
import type { RuntimeClient } from '../runtime/client'
import type { Automation } from '../../shared/automations/automation-definition'
import { assertAutomationEventTriggers } from '../../shared/automation-event-triggers'
import { AUTOMATION_HANDLERS } from './automations'
import { formatAutomationResultsTo } from './automation-results-to'

const BY = '2030-01-01T12:30:00Z'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

/** `orca automations create <argv>` as a bot's chat runs it, against a host that saves what it is
 *  sent, with `saved` changed as the host changes it; returns the create params and what it printed. */
async function create(
  argv: string[],
  host: { callerAnswersThread?: true; saved?: Partial<Automation> } = {}
): Promise<{ params: Record<string, unknown>; printed: string }> {
  vi.stubEnv('ORCA_AGENT_SESSION_ID', 'chat-1')
  const paths = COMMAND_SPECS.flatMap((spec) => specPaths(spec))
  const parsed = normalizeCommandPositionals(
    COMMAND_SPECS,
    parseArgs(['automations', 'create', ...argv], paths, COMMAND_SPECS)
  )
  const listing = { bots: [{ id: 'bot-1', name: 'ranger', agent: 'claude' }], threadReplies: true }
  const call = vi.fn(async (method: string, params?: Record<string, unknown>) =>
    method === 'bots.list'
      ? { result: listing }
      : {
          result: {
            automation: { id: 'a1', rrule: '', dtstart: 0, ...params, ...host.saved },
            ...(host.callerAnswersThread ? { callerAnswersThread: true } : {})
          }
        }
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the create path only calls client.call and reads isRemote.
  const client = { call, isRemote: false } as unknown as RuntimeClient
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  await AUTOMATION_HANDLERS['automations create']({
    flags: parsed.flags,
    client,
    cwd: '/',
    json: false
  })
  const created = call.mock.calls.find(([method]) => method === 'automation.create')
  return { params: created?.[1] ?? {}, printed: log.mock.calls.map(([line]) => line).join('\n') }
}

const REMINDER = ['--bot', 'ranger', '--name', 'Redo', '--prompt', 'Redo it', '--once', '--by', BY]
const TO_CHANNEL = [...REMINDER, '--runs-in', 'new', '--results-to', 'channel:C0123ABCD']

describe('where a bot automation says its results go', () => {
  it('warns when a reminder made while replying in a thread posts a new top-level message, and saves it unchanged', async () => {
    const warned = await create(TO_CHANNEL, { callerAnswersThread: true })
    const quiet = await create(TO_CHANNEL)
    for (const { params } of [warned, quiet]) {
      expect(params.bot).toEqual({
        botId: 'bot-1',
        runsIn: 'new',
        resultsTo: { channel: 'C0123ABCD' }
      })
      expect(params).not.toHaveProperty('runsInDefault')
    }
    expect(warned.printed).toContain('results to: channel C0123ABCD (a new top-level post)')
    expect(warned.printed).toMatch(
      /^Warning: .* instead of replying in the thread\. .*without --runs-in and --results-to\.$/m
    )
    expect(quiet.printed).toContain('results to: channel C0123ABCD (a new top-level post)')
    expect(quiet.printed).not.toContain('Warning:')
  })

  it("says a reminder made in a thread's chat with no flags answers in that thread", async () => {
    const { params, printed } = await create(REMINDER, {
      callerAnswersThread: true,
      saved: {
        bot: {
          botId: 'bot-1',
          runsIn: 'chat',
          chat: { sessionId: 'chat-1', homeIfGone: true, toConversation: true },
          resultsTo: 'chat'
        }
      }
    })
    expect(params).toMatchObject({
      runsInDefault: true,
      bot: { runsIn: 'chat', resultsTo: 'chat' }
    })
    expect(printed).toContain('results to: the thread this chat is replying in')
    expect(printed).not.toContain('Warning:')
  })

  it('names every other place a result goes', () => {
    const target = (resultsTo: NonNullable<Automation['bot']>['resultsTo']) => ({
      runsIn: 'new' as const,
      resultsTo
    })
    expect(formatAutomationResultsTo(target('chat'), undefined)).toBe("results to: the bot's Chat")
    expect(formatAutomationResultsTo(target('thread'), undefined)).toMatch(/each event's thread/)
    expect(formatAutomationResultsTo(target('none'), undefined)).toBe(
      "results to: none (it stays in the run's conversation)"
    )
    expect(
      formatAutomationResultsTo(
        target({ channel: 'C1', ref: 'slack:T1:C1', label: '#ops' }),
        undefined
      )
    ).toBe('results to: #ops (a new top-level post)')
    expect(formatAutomationResultsTo(target({ linearIssue: 'ENG-1' }), undefined)).toBe(
      'results to: Linear issue ENG-1 (a comment)'
    )
    const inThread = {
      runsIn: 'chat' as const,
      chat: { sessionId: 'chat-2', toConversation: true as const },
      resultsTo: { channel: 'C1', label: '#ops' }
    }
    expect(formatAutomationResultsTo(inThread, 'chat-1')).toBe(
      'results to: the thread that chat is replying in, and a copy to #ops (a new top-level post)'
    )
    const inChat = {
      runsIn: 'chat' as const,
      chat: { sessionId: 'chat-2' },
      resultsTo: 'chat' as const
    }
    expect(formatAutomationResultsTo(inChat, 'chat-2')).toBe('results to: this chat')
    expect(formatAutomationResultsTo(inChat, 'chat-1')).toBe('results to: the chat it runs in')
  })

  it('refuses thread results on a reminder by saying what answers in the thread', () => {
    const reminder = {
      id: 'a1',
      once: { by: Date.parse(BY) },
      rrule: '',
      dtstart: Date.UTC(9999, 0, 1),
      bot: { botId: 'bot-1', runsIn: 'new', resultsTo: 'thread' }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the check reads only these fields.
    expect(() => assertAutomationEventTriggers(reminder as unknown as Automation)).toThrow(
      /For a reminder or wait made while replying in a thread, leave out --runs-in and --results-to: it answers in that thread\./
    )
  })
})
