import { afterEach, describe, expect, it, vi } from 'vitest'
import { normalizeCommandPositionals, parseArgs } from '../arguments/args'
import { AUTOMATION_HANDLERS } from './automations'
import { RuntimeClient } from '../runtime/client'
import { AUTOMATION_COMMAND_SPECS } from '../specs/automations'
import { formatAutomationTriggerOptions } from './automation-trigger-options'

afterEach(() => {
  vi.restoreAllMocks()
})

const parseFlags = (argv: string[]) => {
  const paths = AUTOMATION_COMMAND_SPECS.map((spec) => spec.path)
  const parsed = parseArgs(argv, paths, AUTOMATION_COMMAND_SPECS)
  return normalizeCommandPositionals(AUTOMATION_COMMAND_SPECS, parsed).flags
}

const reply = (result: unknown) => ({
  id: 'request',
  ok: true as const,
  result,
  _meta: { runtimeId: 'h' }
})

// A headless server signed out of Orca Cloud; webhooksLocal: its local webhooks are on.
async function createOn(on: string, webhooksLocal: boolean): Promise<unknown[]> {
  const client = new RuntimeClient('/unused', undefined, null, null, 'orca')
  const created: unknown[] = []
  vi.spyOn(client, 'call').mockImplementation(async (method, params) => {
    if (method === 'bots.list') {
      return reply({
        bots: [{ id: 'agent-1', name: 'Scout', agent: 'claude' }],
        threadReplies: true,
        webhooks: true,
        ...(webhooksLocal ? { webhooksLocal: true } : {}),
        connectorStatus: 'signed-out',
        signInServer: 'box1'
      })
    }
    if (method === 'automation.create') {
      created.push(params)
      return reply({ automation: { id: 'automation-1' } })
    }
    throw new Error(`Unexpected RPC ${method}`)
  })
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(process.stdout, 'write').mockReturnValue(true)
  await AUTOMATION_HANDLERS['automations create']({
    flags: parseFlags(
      ['automations', 'create', '--bot', 'Scout', '--name', 't', '--prompt', 't'].concat([
        '--on',
        on,
        '--disabled'
      ])
    ),
    client,
    cwd: '/unused',
    json: true
  })
  return created
}

describe('local webhooks on a host signed out of Orca Cloud', () => {
  it('saves a webhook.call rule, which no Orca Cloud sign-in gates', async () => {
    expect(await createOn('webhook.call', true)).toEqual([
      expect.objectContaining({
        on: [expect.objectContaining({ source: 'webhook' })]
      })
    ])
  })

  it('still refuses Slack, GitHub and Linear rules, and webhooks with local webhooks off', async () => {
    await expect(createOn('slack.mentioned', true)).rejects.toThrow(
      "This Orca server (box1) isn't signed in to Orca Cloud, and Slack events reach Scout through Orca Cloud"
    )
    await expect(createOn('webhook.call', false)).rejects.toThrow(
      'and webhooks reach Scout through Orca Cloud, so nothing was saved'
    )
  })

  it('lists webhook.call in trigger-options without counting webhooks among what needs sign-in', () => {
    const bot = {
      name: 'Scout',
      webhooks: true,
      cloudSignedOut: true,
      signInServer: 'box1'
    }
    const local = formatAutomationTriggerOptions(undefined, {
      ...bot,
      webhooksLocal: true
    })
    expect(local).toContain('webhook.call')
    expect(local).toContain(
      "This Orca server (box1) isn't signed in to Orca Cloud, and Slack, GitHub and Linear events reach Scout through Orca Cloud"
    )
    expect(local).not.toContain('webhook events reach')
    expect(formatAutomationTriggerOptions(undefined, bot)).toContain(
      'Slack, GitHub, Linear and webhook events reach Scout through Orca Cloud'
    )
  })
})
