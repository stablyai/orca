import { afterEach, expect, it, vi } from 'vitest'
import { normalizeCommandPositionals, parseArgs } from '../arguments/args'
import { RuntimeClient } from '../runtime/client'
import { AUTOMATION_COMMAND_SPECS } from '../specs/automations'
import { AutomationUpdate } from '../../shared/rpc-contract/automations/automation-params'
import { AUTOMATION_START_DIR_RUNTIME_CAPABILITY } from '../../shared/automations/automation-runtime-capabilities'
import { AUTOMATION_HANDLERS } from './automations'

afterEach(() => vi.restoreAllMocks())

it.each([
  ['packages/app', 'packages/app'],
  ['', null]
])(
  'carries --start-dir=%j through CLI parsing and the host RPC boundary',
  async (flag, startDir) => {
    const paths = AUTOMATION_COMMAND_SPECS.map((spec) => spec.path)
    const parsed = parseArgs(
      ['automations', 'edit', 'automation-1', `--start-dir=${flag}`],
      paths,
      AUTOMATION_COMMAND_SPECS
    )
    const { flags } = normalizeCommandPositionals(AUTOMATION_COMMAND_SPECS, parsed)
    const client = new RuntimeClient('/unused', undefined, null, null, 'orca')
    const sent: unknown[] = []
    vi.spyOn(client, 'call').mockImplementation(async (method, params) => {
      if (method === 'automation.update') {
        sent.push(AutomationUpdate.parse(JSON.parse(JSON.stringify(params))).updates)
      } else if (method !== 'automation.show' && method !== 'status.get') {
        throw new Error(`Unexpected RPC ${method}`)
      }
      return {
        id: 'request',
        ok: true,
        result: {
          automation: { id: 'automation-1' },
          capabilities: [AUTOMATION_START_DIR_RUNTIME_CAPABILITY]
        },
        _meta: { runtimeId: 'host' }
      }
    })
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await AUTOMATION_HANDLERS['automations edit']({ flags, client, cwd: '/unused', json: true })

    expect(sent[0]).toHaveProperty('startDir', startDir)
  }
)
