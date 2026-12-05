import { afterEach, describe, expect, it, vi } from 'vitest'
import { COMMAND_SPECS } from '../specs/index'
import { normalizeCommandPositionals, parseArgs } from '../arguments/args'
import { specPaths } from '../discovery/command-spec'
import type { RuntimeClient } from '../runtime/client'
import type { Automation } from '../../shared/automations/automation-definition'
import { assertAutomationEventTriggers } from '../../shared/automation-event-triggers'
import { AUTOMATION_HANDLERS } from './automations'
import { isSlackChannelThread } from '../../shared/connectors/slack-channel-thread'
import { formatAutomationResultsTo, type CallerSlackThread } from './automation-results-to'

const BY = '2030-01-01T12:30:00Z'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

type Host = { callerSlackThread?: CallerSlackThread; saved?: Partial<Automation>; json?: boolean }

/** `orca automations create <argv>` as a bot's chat runs it, against a host that saves what it is
 *  sent, with `saved` changed as the host changes it; returns the create params and what it printed. */
async function create(
  argv: string[],
  host: Host = {}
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
            ...(host.callerSlackThread ? { callerSlackThread: host.callerSlackThread } : {})
          }
        }
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the create path only calls client.call and reads isRemote.
  const client = { call, isRemote: false } as unknown as RuntimeClient
  // Each create reads only its own output, though one test makes several.
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  log.mockClear()
  await AUTOMATION_HANDLERS['automations create']({
    flags: parsed.flags,
    client,
    cwd: '/',
    json: host.json === true
  })
  const created = call.mock.calls.find(([method]) => method === 'automation.create')
  return { params: created?.[1] ?? {}, printed: log.mock.calls.map(([line]) => line).join('\n') }
}

const REMINDER = ['--bot', 'ranger', '--name', 'Redo', '--prompt', 'Redo it', '--once', '--by', BY]
const TO_CHANNEL = [...REMINDER, '--runs-in', 'new', '--results-to', 'channel:C0123ABCD']
const IN_THREAD = { callerSlackThread: { place: '#orca' } }

describe('where a bot automation says its results go', () => {
  it('warns when a reminder made in a Slack channel thread posts a new top-level message, and saves it unchanged', async () => {
    const warned = await create(TO_CHANNEL, IN_THREAD)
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
      /^Warning: .* instead of replying in the Slack thread in #orca\. .*remove a1.*without --runs-in and --results-to\.$/m
    )
    expect(quiet.printed).toContain('results to: channel C0123ABCD (a new top-level post)')
    expect(quiet.printed).not.toContain('Warning:')
  })

  it("names --agent in the warning's fix, and --json shows the warning but not the host's hint", async () => {
    const withAgent = await create([...TO_CHANNEL, '--agent', 'codex'], IN_THREAD)
    expect(withAgent.printed).toMatch(
      /without --runs-in, --results-to, --agent, --model and --effort\.$/m
    )
    const json = await create(TO_CHANNEL, { ...IN_THREAD, json: true })
    const shown: { result: Record<string, unknown> } = JSON.parse(json.printed)
    expect(shown.result.warnings).toEqual([expect.stringMatching(/^Warning: /)])
    expect(shown.result).not.toHaveProperty('callerSlackThread')
  })

  it("says a reminder made in a thread's chat with no flags answers in that conversation, and never warns then", async () => {
    const inThread = {
      sessionId: 'chat-1',
      homeIfGone: true as const,
      toConversation: true as const
    }
    const { params, printed } = await create(REMINDER, {
      saved: { bot: { botId: 'bot-1', runsIn: 'chat', chat: inThread, resultsTo: 'chat' } }
    })
    expect(params).toMatchObject({
      runsInDefault: true,
      bot: { runsIn: 'chat', resultsTo: 'chat' }
    })
    expect(printed).toContain(
      "results to: the conversation this chat is replying in; if this chat is closed, the bot's Chat"
    )
    expect(printed).not.toContain('Warning:')
    // A hint beside a saved target that answers in the thread anyway warns of nothing.
    const copied = await create([...REMINDER, '--results-to', 'channel:C0123ABCD'], {
      ...IN_THREAD,
      saved: {
        bot: { botId: 'bot-1', runsIn: 'chat', chat: inThread, resultsTo: { channel: 'C0123ABCD' } }
      }
    })
    expect(copied.printed).not.toContain('Warning:')
  })

  it('counts only a Slack channel thread as one to warn about', () => {
    expect(isSlackChannelThread('T0123:C0123ABCD:1700000000.000100:UBOT')).toBe(true)
    expect(isSlackChannelThread('T0123:D0123ABCD:D0123ABCD:UBOT')).toBe(false)
    expect(isSlackChannelThread('T0123:C0123ABCD')).toBe(false)
    expect(isSlackChannelThread('stablyai/orca#1')).toBe(false)
  })

  it('names every other place a result goes', () => {
    const target = (resultsTo: NonNullable<Automation['bot']>['resultsTo']) => ({
      runsIn: 'new' as const,
      resultsTo
    })
    expect(formatAutomationResultsTo(target('chat'), undefined)).toBe("results to: the bot's Chat")
    expect(formatAutomationResultsTo(target('thread'), undefined)).toBe(
      "results to: each event's thread, pull request or issue (a reply); its run's conversation when the event has none"
    )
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
      chat: { sessionId: 'chat-2', homeIfGone: true as const, toConversation: true as const },
      resultsTo: { channel: 'C1', label: '#ops' }
    }
    expect(formatAutomationResultsTo(inThread, 'chat-1')).toBe(
      "results to: the conversation that chat is replying in, and a copy to #ops (a new top-level post); if that chat is closed, the bot's Chat, and the post still goes out"
    )
    const chosenChat = {
      runsIn: 'chat' as const,
      chat: { sessionId: 'chat-2' },
      resultsTo: { linearIssue: 'ENG-1' }
    }
    expect(formatAutomationResultsTo(chosenChat, 'chat-1')).toBe(
      'results to: Linear issue ENG-1 (a comment); if that chat is closed, the run fails and nothing is posted'
    )
    const inChat = {
      runsIn: 'chat' as const,
      chat: { sessionId: 'chat-2' },
      resultsTo: 'chat' as const
    }
    expect(formatAutomationResultsTo(inChat, 'chat-2')).toBe(
      'results to: this chat; if this chat is closed, the run fails'
    )
    expect(formatAutomationResultsTo(inChat, 'chat-1')).toBe(
      'results to: the chat it runs in; if it is closed, the run fails'
    )
    expect(formatAutomationResultsTo({ ...inChat, resultsTo: 'none' }, 'chat-1')).toBe(
      "results to: none (it stays in the run's conversation); if that chat is closed, the run fails"
    )
  })

  it("names a teammate's Home Chat, not the bot's, when the automation is a teammate's", () => {
    const teammate = 'acct-teammate'
    expect(
      formatAutomationResultsTo({ runsIn: 'new', resultsTo: 'chat', home: teammate }, undefined)
    ).toBe('results to: the Home Chat of the teammate it is for')
    const inThread = {
      runsIn: 'chat' as const,
      chat: { sessionId: 'chat-2', homeIfGone: true as const, toConversation: true as const },
      resultsTo: 'chat' as const,
      home: teammate
    }
    expect(formatAutomationResultsTo(inThread, 'chat-2')).toBe(
      'results to: the conversation this chat is replying in; if this chat is closed, the Home Chat of the teammate it is for'
    )
  })

  it('refuses thread results on a reminder or a chat-run event wait by saying what answers in the thread', () => {
    const hint =
      /For a reminder or wait made while replying in a thread, leave out --runs-in and --results-to \(and --agent, --model and --effort\): it answers in that thread\./
    const reminder = {
      id: 'a1',
      once: { by: Date.parse(BY) },
      rrule: '',
      dtstart: Date.UTC(9999, 0, 1),
      bot: { botId: 'bot-1', runsIn: 'new', resultsTo: 'thread' }
    }
    const eventWait = {
      ...reminder,
      on: [{ id: 'r1', source: 'slack', event: 'message' }],
      bot: { ...reminder.bot, runsIn: 'chat' }
    }
    for (const wait of [reminder, eventWait]) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the check reads only these fields.
      expect(() => assertAutomationEventTriggers(wait as unknown as Automation)).toThrow(hint)
    }
  })
})
