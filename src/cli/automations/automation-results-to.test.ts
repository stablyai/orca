import { describe, expect, it } from 'vitest'
import type {
  Automation,
  AutomationBotTarget
} from '../../shared/automations/automation-definition'
import { assertAutomationEventTriggers } from '../../shared/automation-event-triggers'
import { AUTOMATION_COMMAND_SPECS } from '../specs/automations'
import { formatAutomationResultsTo } from './automation-results-to'

type Target = Pick<AutomationBotTarget, 'runsIn' | 'chat' | 'resultsTo' | 'home'>

describe('automation results-to guidance', () => {
  const threadChat = {
    sessionId: 'chat-2',
    homeIfGone: true as const,
    toConversation: true as const
  }
  const namedChat = { sessionId: 'chat-2' }
  const cases: [Target, string | undefined, string][] = [
    [{ runsIn: 'new', resultsTo: 'chat' }, undefined, "results to: the bot's Chat"],
    [
      { runsIn: 'new', resultsTo: 'chat', home: 'acct-teammate' },
      undefined,
      'results to: the Home Chat of the teammate it is for'
    ],
    [
      { runsIn: 'new', resultsTo: 'thread' },
      undefined,
      "results to: each event's thread, pull request or issue (a reply); its run's conversation when the event has none"
    ],
    [
      { runsIn: 'new', resultsTo: 'none' },
      undefined,
      "results to: none (it stays in the run's conversation)"
    ],
    [
      {
        runsIn: 'new',
        resultsTo: { channel: 'C0123ABCD', ref: 'slack:T1:C0123ABCD', label: '#ops' }
      },
      undefined,
      'results to: #ops (a new top-level post)'
    ],
    [
      { runsIn: 'new', resultsTo: { channel: 'C0123ABCD' } },
      undefined,
      'results to: channel C0123ABCD (a new top-level post)'
    ],
    [
      { runsIn: 'new', resultsTo: { linearIssue: 'ENG-1' } },
      undefined,
      'results to: Linear issue ENG-1 (a comment)'
    ],
    [
      { runsIn: 'chat', chat: threadChat, resultsTo: { channel: 'C0123ABCD', label: '#ops' } },
      'chat-1',
      "results to: the conversation that chat is replying in, and a copy to #ops (a new top-level post); if that chat is closed, the bot's Chat, and the post still goes out"
    ],
    [
      { runsIn: 'chat', chat: threadChat, resultsTo: 'chat', home: 'acct-teammate' },
      'chat-2',
      'results to: the conversation this chat is replying in; if this chat is closed, the Home Chat of the teammate it is for'
    ],
    [
      { runsIn: 'chat', chat: namedChat, resultsTo: { linearIssue: 'ENG-1' } },
      'chat-1',
      'results to: Linear issue ENG-1 (a comment); if that chat is closed, the run fails and nothing is posted'
    ],
    [
      { runsIn: 'chat', chat: namedChat, resultsTo: 'chat' },
      'chat-2',
      'results to: this chat; if this chat is closed, the run fails'
    ],
    [
      { runsIn: 'chat', chat: namedChat, resultsTo: 'chat' },
      'chat-1',
      'results to: the chat it runs in; if it is closed, the run fails'
    ],
    [{ runsIn: 'new', resultsTo: 'owner' }, undefined, 'results to: your DM'],
    [{ runsIn: 'new', resultsTo: 'owner:lark' }, undefined, 'results to: your Feishu / Lark DM'],
    [{ runsIn: 'new', resultsTo: 'owner:telegram' }, undefined, 'results to: your Telegram DM'],
    [{ runsIn: 'new', resultsTo: 'owner:imessage' }, undefined, 'results to: your iMessage chat'],
    [
      { runsIn: 'chat', chat: threadChat, resultsTo: 'owner' },
      'chat-1',
      "results to: the conversation that chat is replying in, and a copy to your DM; if that chat is closed, the bot's Chat, and the post still goes out"
    ],
    [
      { runsIn: 'chat', chat: namedChat, resultsTo: 'none' },
      'chat-1',
      "results to: none (it stays in the run's conversation); if that chat is closed, the run fails"
    ]
  ]

  it('formats results to: for every target and closed-chat fallback', () => {
    for (const [target, caller, expected] of cases) {
      expect(formatAutomationResultsTo(target, caller)).toBe(expected)
    }
  })

  it('refuses --results-to thread on a reminder or chat-run event wait with the caller-thread hint, and omits it on a recurring schedule', () => {
    const base =
      "--results-to thread answers in each event's thread, so only events can start the automation."
    const hint =
      'For a reminder or wait made while replying in a thread, leave out --runs-in and --results-to (and --agent, --model and --effort): it answers in that thread.'
    const reminder = {
      id: 'a1',
      once: { by: Date.parse('2030-01-01T12:30:00Z') },
      rrule: '',
      dtstart: Date.UTC(9999, 0, 1),
      bot: { botId: 'bot-1', runsIn: 'new', resultsTo: 'thread' }
    }
    const eventWait = {
      ...reminder,
      on: [{ id: 'r1', source: 'slack', event: 'message' }],
      bot: { ...reminder.bot, runsIn: 'chat' }
    }
    const recurring = {
      id: 'a2',
      rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
      dtstart: Date.UTC(2030, 0, 1),
      bot: { botId: 'bot-1', runsIn: 'new', resultsTo: 'thread' }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the check reads only these fields.
    expect(() => assertAutomationEventTriggers(reminder as unknown as Automation)).toThrow(
      `${base} ${hint}`
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the check reads only these fields.
    expect(() => assertAutomationEventTriggers(eventWait as unknown as Automation)).toThrow(hint)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the check reads only these fields.
    expect(() => assertAutomationEventTriggers(recurring as unknown as Automation)).toThrow(
      new RegExp(`^${base.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`)
    )
  })

  it('documents leaving out --runs-in and --results-to and printing results to: in create help', () => {
    const notes =
      AUTOMATION_COMMAND_SPECS.find(
        (spec) => spec.path.join(' ') === 'automations create'
      )?.notes?.join('\n') ?? ''
    expect(notes).toContain('leave out --runs-in and --results-to')
    expect(notes).toContain('create and show print where the result goes as `results to:`.')
  })
})
