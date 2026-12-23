import { afterEach, describe, expect, it, vi } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import { AUTOMATION_HANDLERS } from './automations'
import {
  AutomationCreate,
  AutomationUpdate
} from '../../shared/rpc-contract/automations/automation-params'

afterEach(() => {
  vi.restoreAllMocks()
})

const BOT = { id: 'bot-1', name: 'Scout', agent: 'claude' }

const COMMANDS = [
  {
    label: 'create',
    command: 'automations create',
    method: 'automation.create',
    flags: [
      ['name', 'Daily review'],
      ['trigger', 'daily'],
      ['provider', 'codex'],
      ['prompt', 'Review changes']
    ]
  },
  {
    label: 'edit',
    command: 'automations edit',
    method: 'automation.update',
    flags: [['id', 'automation-1']]
  },
  {
    label: 'bot automation create',
    command: 'automations create',
    method: 'automation.create',
    flags: [
      ['bot', 'Scout'],
      ['name', 'Daily triage'],
      ['trigger', 'daily'],
      ['prompt', 'Triage new issues']
    ]
  }
] as const

function stubClient(): { client: RuntimeClient; sent: Map<string, unknown> } {
  const client = new RuntimeClient('/unused', undefined, null, 'test-host', 'orca')
  const sent = new Map<string, unknown>()
  vi.spyOn(client, 'call').mockImplementation(async (method, params) => {
    // Round-trip through JSON and the host schema, as the runtime does.
    const wire: unknown = JSON.parse(JSON.stringify(params ?? {}))
    if (method === 'automation.create') {
      sent.set(method, AutomationCreate.parse(wire))
    } else if (method === 'automation.update') {
      sent.set(method, AutomationUpdate.parse(wire).updates)
    }
    const automation = { id: 'automation-1', workspaceMode: 'new_per_run' }
    return {
      id: 'request',
      ok: true,
      result: { automation, owner: null, bots: [BOT], threadReplies: true },
      _meta: { runtimeId: 'host' }
    }
  })
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(process.stdout, 'write').mockReturnValue(true)
  return { client, sent }
}

describe('--missed-run-grace-minutes', () => {
  it.each(COMMANDS)('sends a zero grace on $label', async (spec) => {
    const { client, sent } = stubClient()
    const flags = new Map<string, string>([...spec.flags, ['missed-run-grace-minutes', '0']])

    await AUTOMATION_HANDLERS[spec.command]({ flags, client, cwd: '/unused', json: true })

    expect(sent.get(spec.method)).toHaveProperty('missedRunGraceMinutes', 0)
  })

  it.each(COMMANDS.flatMap((spec) => ['-1', '1.5'].map((value) => ({ ...spec, value }))))(
    'refuses $value on $label',
    async (spec) => {
      const { client, sent } = stubClient()
      const flags = new Map<string, string>([
        ...spec.flags,
        ['missed-run-grace-minutes', spec.value]
      ])

      await expect(
        AUTOMATION_HANDLERS[spec.command]({ flags, client, cwd: '/unused', json: true })
      ).rejects.toMatchObject({
        code: 'invalid_argument',
        message: 'Invalid non-negative integer for --missed-run-grace-minutes'
      })
      expect(sent.has(spec.method)).toBe(false)
    }
  )
})
