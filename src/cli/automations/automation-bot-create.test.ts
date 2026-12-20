import { describe, expect, it, vi } from 'vitest'
import type { RuntimeClient } from '../runtime/client'
import {
  applyBotAgentSetupEdit,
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
    ).rejects.toThrow('--runs-in must be new, hidden, chat or chat:<id>')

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

  it('rejects --deliver-only without --bot, rejects empty delivery limits, and preserves enabled on partial edit', async () => {
    const call = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: getBotTargetFlags only calls client.call.
    const client = { call } as unknown as RuntimeClient

    await expect(
      getBotTargetFlags(
        new Map<string, string | boolean>([['deliver-only', true]]),
        client,
        undefined,
        { dtstart: 0 }
      )
    ).rejects.toThrow(/need --bot/)

    expect(() =>
      getBotTargetEditFlags(new Map<string, string | boolean>([['deliver-max-length', '']]))
    ).toThrow(/--deliver-max-length must be a positive integer/)

    const edits = getBotTargetEditFlags(
      new Map<string, string | boolean>([['deliver-max-length', '2000']])
    )
    const updated = editedBotTarget(
      {
        bot: {
          botId: 'bot-1',
          runsIn: 'new',
          resultsTo: 'chat',
          deliverOnly: { enabled: true, maxPerHour: 5 }
        }
      },
      edits
    )
    expect(updated?.deliverOnly).toEqual({ enabled: true, maxLength: 2000, maxPerHour: 5 })
  })
})
