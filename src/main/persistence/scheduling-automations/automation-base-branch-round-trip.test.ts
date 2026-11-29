import { afterEach, expect, it, vi } from 'vitest'
import { normalizeCommandPositionals, parseArgs } from '../../../cli/arguments/args'
import { AUTOMATION_HANDLERS } from '../../../cli/automations/automations'
import { RuntimeClient } from '../../../cli/runtime/client'
import { AUTOMATION_COMMAND_SPECS } from '../../../cli/specs/automations'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import { AutomationUpdate } from '../../../shared/rpc-contract/automations/automation-params'
import {
  createAutomation,
  updateAutomation,
  type AutomationDefinitionOperations
} from './automation-definition-operations'

afterEach(() => {
  vi.restoreAllMocks()
})

it.each([
  { input: 'an empty', args: ['--base-branch='], expected: null },
  { input: 'a whitespace-only', args: ['--base-branch', '   '], expected: null },
  { input: 'a padded', args: ['--base-branch', ' main '], expected: 'main' }
])('saves $expected for $input base branch on edit', async ({ args, expected }) => {
  const operations: AutomationDefinitionOperations = {
    state: getDefaultPersistedState('/unused'),
    storageAuthority: 'runtime',
    flush: () => {},
    recordCreated: () => {}
  }
  operations.state.repos.push({
    id: 'repo',
    path: '/unused',
    displayName: 'Test repo',
    badgeColor: '',
    addedAt: 0
  })
  const current = createAutomation(operations, {
    name: 'Nightly',
    prompt: 'Review changes',
    agentId: 'codex',
    projectId: 'repo',
    workspaceMode: 'new_per_run',
    baseBranch: 'release',
    timezone: 'UTC',
    rrule: 'FREQ=DAILY',
    dtstart: 0,
    enabled: false
  })
  const argv = ['automations', 'edit', current.id, ...args]
  const paths = AUTOMATION_COMMAND_SPECS.map((spec) => spec.path)
  const parsed = parseArgs(argv, paths, AUTOMATION_COMMAND_SPECS)
  const { flags } = normalizeCommandPositionals(AUTOMATION_COMMAND_SPECS, parsed)
  const client = new RuntimeClient('/unused', undefined, null, null, 'orca')
  vi.spyOn(client, 'call').mockImplementation(async (method, params) => {
    let automation = current
    if (method === 'automation.update') {
      const { id, updates } = AutomationUpdate.parse(JSON.parse(JSON.stringify(params)))
      automation = updateAutomation(operations, id, updates)
    } else if (method !== 'automation.show') {
      throw new Error(`Unexpected RPC ${method}`)
    }
    return { id: 'request', ok: true, result: { automation }, _meta: { runtimeId: 'host' } }
  })
  vi.spyOn(console, 'log').mockImplementation(() => {})

  await AUTOMATION_HANDLERS['automations edit']({ flags, client, cwd: '/unused', json: true })

  expect(operations.state.automations?.[0]?.baseBranch).toBe(expected)
})
