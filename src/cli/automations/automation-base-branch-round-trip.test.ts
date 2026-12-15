import { afterEach, expect, it, vi } from 'vitest'
import { normalizeCommandPositionals, parseArgs } from '../arguments/args'
import { AUTOMATION_HANDLERS } from './automations'
import { RuntimeClient } from '../runtime/client'
import { AUTOMATION_COMMAND_SPECS } from '../specs/automations'
import { AutomationUpdate } from '../../shared/rpc-contract/automations/automation-params'

afterEach(() => {
  vi.restoreAllMocks()
})

it.each([
  { input: 'an empty', args: ['--base-branch='], expected: null },
  { input: 'a whitespace-only', args: ['--base-branch', '   '], expected: null },
  { input: 'a padded', args: ['--base-branch', ' main '], expected: 'main' }
])('sends $expected over the wire for $input base branch on edit', async ({ args, expected }) => {
  const argv = ['automations', 'edit', 'automation-1', ...args]
  const paths = AUTOMATION_COMMAND_SPECS.map((spec) => spec.path)
  const parsed = parseArgs(argv, paths, AUTOMATION_COMMAND_SPECS)
  const { flags } = normalizeCommandPositionals(AUTOMATION_COMMAND_SPECS, parsed)
  const client = new RuntimeClient('/unused', undefined, null, null, 'orca')
  const sent: unknown[] = []
  vi.spyOn(client, 'call').mockImplementation(async (method, params) => {
    if (method === 'automation.update') {
      // Round-trip through JSON and the host schema, as the runtime does.
      sent.push(AutomationUpdate.parse(JSON.parse(JSON.stringify(params))).updates)
    } else if (method !== 'automation.show') {
      throw new Error(`Unexpected RPC ${method}`)
    }
    return {
      id: 'request',
      ok: true,
      result: { automation: { id: 'automation-1' } },
      _meta: { runtimeId: 'host' }
    }
  })
  vi.spyOn(console, 'log').mockImplementation(() => {})

  await AUTOMATION_HANDLERS['automations edit']({ flags, client, cwd: '/unused', json: true })

  expect(sent).toHaveLength(1)
  expect(sent[0]).toHaveProperty('baseBranch', expected)
})
