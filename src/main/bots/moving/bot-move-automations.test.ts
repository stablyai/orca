import { describe, expect, it } from 'vitest'
import type { Automation } from '#shared/automations/automation-definition'
import {
  BotMoveAutomationsSchema,
  botMoveAutomationTarget,
  botMoveAutomations
} from './bot-move-automations'
import { isComputerBoundAutomation } from './bot-move-computer-bound'
import { BotMoveTargetStateSchema } from './bot-move-target-state'

function automation(fields: Partial<Automation>): Automation {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test double carrying only the fields the code under test reads.
  return {
    name: 'Digest',
    prompt: 'Sum up the day',
    rrule: 'FREQ=DAILY;BYHOUR=9',
    timezone: 'Europe/Budapest',
    enabled: true,
    missedRunGraceMinutes: 60,
    bot: { botId: 'b1', runsIn: 'new', resultsTo: 'chat' },
    ...fields
  } as Automation
}

describe('a moved bot’s automations', () => {
  it('carries the scheduled ones, names the event ones, and leaves waits and other bots’', () => {
    const { carried, eventNames } = botMoveAutomations(
      [
        automation({ timezoneExplicit: true }),
        automation({
          name: 'In chat',
          precheck: { command: 'pwsh check.ps1', timeoutSeconds: 30 },
          bot: {
            botId: 'b1',
            runsIn: 'chat',
            chat: { sessionId: 'old-chat' },
            resultsTo: { channel: 'C1', label: '#ops' },
            letBotReact: false
          }
        }),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test double carrying only the fields the code under test reads.
        automation({ name: 'On PR', on: [{ source: 'github', event: 'pr_opened' }] as never }),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test double carrying only the fields the code under test reads.
        automation({ name: 'Wait', once: { by: 1 } as never }),
        automation({ name: 'Other bot', bot: { botId: 'b2', runsIn: 'new', resultsTo: 'chat' } })
      ],
      'b1',
      (entry) => isComputerBoundAutomation(entry, 'win32', 'linux')
    )
    expect(eventNames).toEqual(['On PR'])
    expect(carried).toEqual([
      {
        name: 'Digest',
        prompt: 'Sum up the day',
        rrule: 'FREQ=DAILY;BYHOUR=9',
        timezone: 'Europe/Budapest',
        runsIn: 'new',
        resultsTo: 'chat',
        missedRunGraceMinutes: 60,
        turnOn: true
      },
      {
        name: 'In chat',
        prompt: 'Sum up the day',
        rrule: 'FREQ=DAILY;BYHOUR=9',
        runsIn: 'chat',
        chatSessionId: 'old-chat',
        resultsTo: { channel: 'C1', label: '#ops' },
        letBotReact: false,
        precheck: { command: 'pwsh check.ps1', timeoutSeconds: 30 },
        missedRunGraceMinutes: 60,
        // It runs a script only the old computer has.
        turnOn: false
      }
    ])
    // What the package holds reads back the same.
    expect(BotMoveAutomationsSchema.parse(JSON.parse(JSON.stringify(carried)))).toEqual(carried)

    expect(botMoveAutomationTarget(carried[1]!, 'new-bot', { 'old-chat': 'new-chat' })).toEqual({
      botId: 'new-bot',
      runsIn: 'chat',
      chat: { sessionId: 'new-chat' },
      resultsTo: { channel: 'C1', label: '#ops' },
      letBotReact: false
    })
    // A chat that didn't move: the run goes to the Home Chat.
    expect(botMoveAutomationTarget(carried[1]!, 'new-bot', {}).chat).toBeUndefined()
  })

  it('reads back an unpack record that wrote Codex and Droid chats', () => {
    const written = ['claude', 'grok', 'codex', 'droid'].map((agent) => ({
      agent,
      temp: '/t',
      destination: '/d'
    }))
    const state = BotMoveTargetStateSchema.parse({
      moveId: 'm',
      botId: 'b',
      peer: 'host-a',
      unpacking: {
        homeChat: null,
        chats: [],
        written,
        itemUids: [],
        workIds: [],
        automationIds: ['a1']
      }
    })
    expect(state.unpacking?.written.map((entry) => entry.agent)).toEqual([
      'claude',
      'grok',
      'codex',
      'droid'
    ])
  })
})
