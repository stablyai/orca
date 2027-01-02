import { describe, expect, it, vi } from 'vitest'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeClient } from '../runtime/client'
import type { Automation } from '#shared/automations/automation-definition'
import {
  createBotAutomation,
  editedBotTarget,
  getBotAgentSetupEdit,
  getBotTargetEditFlags,
  getBotTargetFlags
} from './automation-bot-create'

describe('--let-bot-react', () => {
  it('sets it on create and edit, keeps the saved choice when omitted, and refuses on where it does nothing', async () => {
    const call = vi.fn(async () => ({
      result: { bots: [{ id: 'bot-1', name: 'ops-bot', agent: 'claude' }], threadReplies: false }
    }))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: getBotTargetFlags only calls client.call.
    const client = { call } as unknown as RuntimeClient
    const create = (extra: [string, string][]) =>
      getBotTargetFlags(new Map([['bot', 'ops-bot'], ...extra]), client, undefined, { dtstart: 0 })

    const reacting = await create([['let-bot-react', 'on']])
    expect(reacting?.target).toEqual({
      botId: 'bot-1',
      runsIn: 'new',
      resultsTo: 'chat',
      letBotReact: true
    })
    // Without --runs-in the host would move it into the calling chat, where it can't react.
    const flags = new Map([
      ['name', 'n'],
      ['prompt', 'p']
    ])
    await createBotAutomation(client, flags, reacting!, { rrule: 'FREQ=DAILY', dtstart: 1 }, [])
    expect(call).toHaveBeenLastCalledWith(
      'automation.create',
      expect.not.objectContaining({ runsInDefault: true })
    )
    await expect(
      create([
        ['runs-in', 'chat'],
        ['let-bot-react', 'on']
      ])
    ).rejects.toThrow('--let-bot-react on needs --runs-in new and --results-to chat')
    await expect(create([['let-bot-react', 'yes']])).rejects.toThrow(
      '--let-bot-react must be on or off'
    )

    const saved: Pick<Automation, 'bot'> = {
      bot: { botId: 'bot-1', runsIn: 'new', resultsTo: 'chat', letBotReact: true }
    }
    const edit = (flags: [string, string][]) =>
      editedBotTarget(saved, getBotTargetEditFlags(new Map(flags)))
    expect(edit([['results-to', 'none']])).toMatchObject({ resultsTo: 'none', letBotReact: true })
    expect(edit([['let-bot-react', 'off']])?.letBotReact).toBe(false)
    const idle: Pick<Automation, 'bot'> = {
      bot: { botId: 'bot-1', runsIn: 'new', resultsTo: 'none' }
    }
    expect(() =>
      editedBotTarget(idle, getBotTargetEditFlags(new Map([['let-bot-react', 'on']])))
    ).toThrow('--let-bot-react on needs --runs-in new and --results-to chat')
  })
})

describe('getBotAgentSetupEdit', () => {
  it('returns undefined when no agent setup flags are passed', () => {
    expect(getBotAgentSetupEdit(new Map())).toBeUndefined()
  })

  it.each([
    ['agent', ''],
    ['agent', '   '],
    ['model', ''],
    ['model', '   '],
    ['effort', ''],
    ['effort', '   ']
  ])('rejects a blank --%s flag (%j)', (flag, value) => {
    const flags = new Map<string, string | boolean>([[flag, value]])
    expect(() => getBotAgentSetupEdit(flags)).toThrow(RuntimeClientError)
    expect(() => getBotAgentSetupEdit(flags)).toThrow(`Missing value for --${flag}`)
  })

  it('rejects --agent bot paired with a blank --model or --effort', () => {
    const withBlankModel = new Map<string, string | boolean>([
      ['agent', 'bot'],
      ['model', '']
    ])
    const withBlankEffort = new Map<string, string | boolean>([
      ['agent', 'bot'],
      ['effort', '   ']
    ])
    expect(() => getBotAgentSetupEdit(withBlankModel)).toThrow('Missing value for --model')
    expect(() => getBotAgentSetupEdit(withBlankEffort)).toThrow('Missing value for --effort')
  })

  it('returns a clear edit for --agent bot when model and effort are omitted', () => {
    expect(getBotAgentSetupEdit(new Map([['agent', 'bot']]))).toEqual({ kind: 'clear' })
  })

  it('keeps trimmed --agent, --model, and --effort values', () => {
    const flags = new Map<string, string | boolean>([
      ['agent', ' codex '],
      ['model', ' gpt-5.4 '],
      ['effort', ' high ']
    ])
    expect(getBotAgentSetupEdit(flags)).toEqual({
      kind: 'set',
      agent: 'codex',
      model: 'gpt-5.4',
      effort: 'high'
    })
  })
})
