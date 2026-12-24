import { describe, expect, it, vi } from 'vitest'
import type { RuntimeClient } from '../runtime/client'
import { AUTOMATION_SCHEDULE_SPREAD_OPT_OUT_RUNTIME_CAPABILITY } from '../../shared/automations/automation-runtime-capabilities'
import {
  applyBotAgentSetupEdit,
  createBotAutomation,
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

describe('createBotAutomation schedule-spread pin', () => {
  it('forwards the probed runtime id as preflightRuntimeId on automation.create', async () => {
    const call = vi.fn(async (method: string) => {
      if (method === 'bots.list') {
        return {
          id: 'request',
          ok: true,
          result: {
            bots: [{ id: 'bot-1', name: 'ops-bot', agent: 'claude' }],
            webhooks: false,
            threadReplies: false
          },
          _meta: { runtimeId: 'bot-host-runtime' }
        }
      }
      if (method === 'status.get') {
        return {
          id: 'request',
          ok: true,
          result: { capabilities: [AUTOMATION_SCHEDULE_SPREAD_OPT_OUT_RUNTIME_CAPABILITY] },
          _meta: { runtimeId: 'bot-host-runtime' }
        }
      }
      return {
        id: 'request',
        ok: true,
        result: { automation: { id: 'automation-1' } },
        _meta: { runtimeId: 'bot-host-runtime' }
      }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: createBotAutomation only calls client.call.
    const client = { call } as unknown as RuntimeClient
    const flags = new Map<string, string | boolean>([
      ['bot', 'ops-bot'],
      ['name', 'Nightly'],
      ['prompt', 'Report'],
      ['skip-schedule-spread', true]
    ])
    const resolved = await getBotTargetFlags(flags, client, undefined, { dtstart: 0 })
    if (!resolved) {
      throw new Error('bot target missing')
    }
    call.mockClear()

    await createBotAutomation(
      client,
      flags,
      resolved,
      { rrule: 'FREQ=DAILY', dtstart: 0 },
      undefined
    )

    expect(call.mock.calls.map(([method]) => method)).toEqual(['status.get', 'automation.create'])
    expect(call).toHaveBeenCalledWith(
      'automation.create',
      expect.objectContaining({ skipScheduleSpread: true }),
      { preflightRuntimeId: 'bot-host-runtime' }
    )
  })
})
