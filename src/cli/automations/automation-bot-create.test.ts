import { describe, expect, it, vi } from 'vitest'
import type { RuntimeClient } from '../runtime/client'
import type { Automation } from '../../shared/automations/automation-definition'
import {
  applyBotAgentSetupEdit,
  createBotAutomation,
  editedBotTarget,
  getBotTargetEditFlags,
  getBotTargetFlags
} from './automation-bot-create'

describe('applyBotAgentSetupEdit', () => {
  it('refuses a Pi model without its provider, which Pi chats cannot select', () => {
    for (const [base, edit] of [
      [{ agent: 'pi' }, { kind: 'set', model: 'gpt-6.2-sol' }],
      [{ agent: 'claude' }, { kind: 'set', agent: 'pi', model: 'gpt-6.2-sol' }],
      [
        { agent: 'pi', launch: { model: 'gpt-6.2-sol' } },
        { kind: 'set', effort: 'high' }
      ]
    ] as const) {
      expect(() => applyBotAgentSetupEdit(base, edit)).toThrow(/provider\/id/)
    }
    expect(
      applyBotAgentSetupEdit({ agent: 'pi' }, { kind: 'set', model: 'openai-codex/gpt-6.2-sol' })
    ).toEqual({ agent: 'pi', launch: { model: 'openai-codex/gpt-6.2-sol' } })
  })
})

describe('getBotTargetFlags', () => {
  it('rejects empty --runs-in and --results-to instead of falling back to defaults', async () => {
    const call = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: getBotTargetFlags only calls client.call.
    const client = { call } as unknown as RuntimeClient

    await expect(
      getBotTargetFlags(
        new Map<string, string | boolean>([
          ['bot', 'ops-bot'],
          ['runs-in', '']
        ]),
        client,
        undefined,
        { dtstart: 0 }
      )
    ).rejects.toThrow('--runs-in must be new, chat or chat:<id>')

    await expect(
      getBotTargetFlags(
        new Map<string, string | boolean>([
          ['bot', 'ops-bot'],
          ['results-to', '']
        ]),
        client,
        undefined,
        { dtstart: 0 }
      )
    ).rejects.toThrow(
      '--results-to must be chat, thread, owner, none, channel:<channel> or linear:<issue>'
    )

    expect(call).not.toHaveBeenCalled()
  })

  it('parses --results-to owner and rejects connector-qualified owner targets', async () => {
    const call = vi.fn(async () => ({
      result: {
        bots: [{ id: 'bot-1', name: 'ops-bot', agent: 'claude' }],
        webhooks: false,
        threadReplies: false
      }
    }))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: getBotTargetFlags only calls client.call.
    const client = { call } as unknown as RuntimeClient

    const resolved = await getBotTargetFlags(
      new Map<string, string | boolean>([
        ['bot', 'ops-bot'],
        ['results-to', 'owner']
      ]),
      client,
      undefined,
      { dtstart: 0 }
    )
    expect(resolved?.target.resultsTo).toBe('owner')

    await expect(
      getBotTargetFlags(
        new Map<string, string | boolean>([
          ['bot', 'ops-bot'],
          ['results-to', 'owner:feishu']
        ]),
        client,
        undefined,
        { dtstart: 0 }
      )
    ).rejects.toThrow(
      '--results-to must be chat, thread, owner, none, channel:<channel> or linear:<issue>'
    )
  })

  it('keeps default runsIn and resultsTo when --runs-in and --results-to are omitted', async () => {
    const call = vi.fn(async () => ({
      result: {
        bots: [{ id: 'bot-1', name: 'ops-bot', agent: 'claude' }],
        webhooks: false,
        threadReplies: false
      }
    }))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: getBotTargetFlags only calls client.call.
    const client = { call } as unknown as RuntimeClient

    const resolved = await getBotTargetFlags(
      new Map<string, string | boolean>([['bot', 'ops-bot']]),
      client,
      undefined,
      { dtstart: 0 }
    )

    expect(resolved?.target).toEqual({ botId: 'bot-1', runsIn: 'new', resultsTo: 'chat' })
  })
})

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
  })
})
