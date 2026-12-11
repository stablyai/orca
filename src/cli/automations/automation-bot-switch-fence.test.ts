import { afterEach, describe, expect, it, vi } from 'vitest'
import { AutomationUpdate } from '../../shared/rpc-contract/automations/automation-params'
import { normalizeCommandPositionals, parseArgs } from '../arguments/args'
import { AUTOMATION_COMMAND_SPECS } from '../specs/automations'
import { RuntimeClient } from '../runtime/client'
import { AUTOMATION_HANDLERS } from './automations'

afterEach(() => {
  vi.restoreAllMocks()
})

const parseFlags = (argv: string[]) => {
  const paths = AUTOMATION_COMMAND_SPECS.map((spec) => spec.path)
  return normalizeCommandPositionals(
    AUTOMATION_COMMAND_SPECS,
    parseArgs(argv, paths, AUTOMATION_COMMAND_SPECS)
  ).flags
}

describe('automations edit --bot', () => {
  it('sends the bot it validated as the update fence', async () => {
    const client = new RuntimeClient('/unused', undefined, null, null, 'orca')
    const sent: unknown[] = []
    vi.spyOn(client, 'call').mockImplementation(async (method, params) => {
      if (method === 'bots.list') {
        return {
          id: 'request',
          ok: true,
          result: {
            bots: [{ id: 'bot-b', name: 'Other', agent: 'codex' }],
            threadReplies: false
          },
          _meta: { runtimeId: 'host' }
        }
      }
      if (method === 'automation.show') {
        return {
          id: 'request',
          ok: true,
          result: {
            automation: {
              id: 'auto-1',
              workspaceMode: 'existing',
              bot: { botId: 'bot-a', runsIn: 'new', resultsTo: 'chat' }
            }
          },
          _meta: { runtimeId: 'host' }
        }
      }
      if (method === 'automation.update') {
        sent.push(AutomationUpdate.parse(JSON.parse(JSON.stringify(params))))
        return {
          id: 'request',
          ok: true,
          result: { automation: { id: 'auto-1' } },
          _meta: { runtimeId: 'host' }
        }
      }
      throw new Error(`Unexpected RPC ${method}`)
    })
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await AUTOMATION_HANDLERS['automations edit']({
      flags: parseFlags(['automations', 'edit', 'auto-1', '--bot', 'Other']),
      client,
      cwd: '/unused',
      json: true
    })

    expect(sent).toEqual([
      expect.objectContaining({
        id: 'auto-1',
        unchangedSince: { bot: { botId: 'bot-a', runsIn: 'new', resultsTo: 'chat' } },
        updates: expect.objectContaining({
          bot: { botId: 'bot-b', runsIn: 'new', resultsTo: 'chat' }
        })
      })
    ])
  })

  it('fences a results-to edit that resends the bot it read', async () => {
    const client = new RuntimeClient('/unused', undefined, null, null, 'orca')
    const sent: unknown[] = []
    vi.spyOn(client, 'call').mockImplementation(async (method, params) => {
      if (method === 'automation.show') {
        return {
          id: 'request',
          ok: true,
          result: {
            automation: {
              id: 'auto-1',
              workspaceMode: 'existing',
              bot: { botId: 'bot-a', runsIn: 'new', resultsTo: 'chat' }
            }
          },
          _meta: { runtimeId: 'host' }
        }
      }
      if (method === 'automation.update') {
        sent.push(AutomationUpdate.parse(JSON.parse(JSON.stringify(params))))
        return {
          id: 'request',
          ok: true,
          result: { automation: { id: 'auto-1' } },
          _meta: { runtimeId: 'host' }
        }
      }
      throw new Error(`Unexpected RPC ${method}`)
    })
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await AUTOMATION_HANDLERS['automations edit']({
      flags: parseFlags(['automations', 'edit', 'auto-1', '--results-to', 'none']),
      client,
      cwd: '/unused',
      json: true
    })

    expect(sent).toEqual([
      expect.objectContaining({
        id: 'auto-1',
        unchangedSince: { bot: { botId: 'bot-a', runsIn: 'new', resultsTo: 'chat' } },
        updates: expect.objectContaining({
          bot: { botId: 'bot-a', runsIn: 'new', resultsTo: 'none' }
        })
      })
    ])
  })
})
