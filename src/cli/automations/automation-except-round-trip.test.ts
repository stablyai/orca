import { afterEach, describe, expect, it, vi } from 'vitest'
import { normalizeCommandPositionals, parseArgs } from '../arguments/args'
import { AUTOMATION_HANDLERS } from './automations'
import { RuntimeClient } from '../runtime/client'
import { AUTOMATION_COMMAND_SPECS } from '../specs/automations'
import {
  AutomationCreate,
  AutomationUpdate
} from '../../shared/rpc-contract/automations/automation-params'

afterEach(() => {
  vi.restoreAllMocks()
})

const parseFlags = (argv: string[]) => {
  const paths = AUTOMATION_COMMAND_SPECS.map((spec) => spec.path)
  const parsed = parseArgs(argv, paths, AUTOMATION_COMMAND_SPECS)
  return normalizeCommandPositionals(AUTOMATION_COMMAND_SPECS, parsed).flags
}

describe('automations --on except= RPC round-trip', () => {
  it('passes exceptFrom through the strict RPC schemas on create and edit', async () => {
    const client = new RuntimeClient('/unused', undefined, null, null, 'orca')
    const created: unknown[] = []
    const updated: unknown[] = []
    vi.spyOn(client, 'call').mockImplementation(async (method, params) => {
      if (method === 'bots.list') {
        return {
          id: 'request',
          ok: true,
          result: {
            bots: [
              {
                id: 'agent-1',
                name: 'Scout',
                agent: 'claude',
                linear: { workspaceId: 'org-1', workspaceName: 'Acme' }
              }
            ],
            threadReplies: true
          },
          _meta: { runtimeId: 'host' }
        }
      }
      if (method === 'automation.create') {
        created.push(AutomationCreate.parse(JSON.parse(JSON.stringify(params))))
        return {
          id: 'request',
          ok: true,
          result: { automation: { id: 'automation-1' } },
          _meta: { runtimeId: 'host' }
        }
      }
      if (method === 'automation.show') {
        return {
          id: 'request',
          ok: true,
          result: {
            automation: {
              id: 'automation-1',
              workspaceMode: 'existing',
              bot: { botId: 'agent-1', runsIn: 'new', resultsTo: 'thread' }
            }
          },
          _meta: { runtimeId: 'host' }
        }
      }
      if (method === 'automation.update') {
        updated.push(AutomationUpdate.parse(JSON.parse(JSON.stringify(params))).updates)
        return {
          id: 'request',
          ok: true,
          result: { automation: { id: 'automation-1' } },
          _meta: { runtimeId: 'host' }
        }
      }
      throw new Error(`Unexpected RPC ${method}`)
    })
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(process.stdout, 'write').mockReturnValue(true)

    await AUTOMATION_HANDLERS['automations create']({
      flags: parseFlags([
        'automations',
        'create',
        '--bot',
        'Scout',
        '--name',
        'Triage Linear',
        '--on',
        'linear.issue_moved in=ENG except=@release-service',
        '--prompt',
        'Triage updates'
      ]),
      client,
      cwd: '/unused',
      json: true
    })

    await AUTOMATION_HANDLERS['automations edit']({
      flags: parseFlags([
        'automations',
        'edit',
        'automation-1',
        '--on',
        'linear.issue_moved in=ENG from=@sam except=@release-service,@ci'
      ]),
      client,
      cwd: '/unused',
      json: true
    })

    expect(created).toEqual([
      expect.objectContaining({
        on: [
          expect.objectContaining({
            source: 'linear',
            event: 'issue_moved',
            in: ['ENG'],
            exceptFrom: ['@release-service']
          })
        ]
      })
    ])
    expect(updated).toEqual([
      expect.objectContaining({
        on: [
          expect.objectContaining({
            source: 'linear',
            event: 'issue_moved',
            in: ['ENG'],
            from: ['@sam'],
            exceptFrom: ['@ci', '@release-service']
          })
        ]
      })
    ])
  })
})
