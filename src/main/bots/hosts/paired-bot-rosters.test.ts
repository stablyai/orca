import { describe, expect, it } from 'vitest'
import { formatBotRosterEntry } from '#shared/bot-roster'
import { botNotFound } from '../requests/bot-request-policy'
import {
  readPairedBotRosters,
  readPairedServerBots,
  type PairedBotServers
} from './paired-bot-rosters'

describe('readPairedServerBots', () => {
  it('asks each peer only for its own bots and drops a pairing back to this host', async () => {
    const calls: [string, string, unknown][] = []
    const runtimeIds: Record<string, string> = { b: 'rt-b', self: 'rt-a' }
    const orchestration: PairedBotServers = {
      listOrchestrationWorkerServers: async () => [
        { environmentId: 'b', name: 'mac-studio' },
        { environmentId: 'self', name: 'orca-ha' },
        { environmentId: 'down', name: 'down' }
      ],
      callOrchestrationWorkerServer: async (selector, method, params) => {
        calls.push([selector, method, params])
        if (selector === 'down') {
          throw new Error('unreachable')
        }
        return method === 'status.get'
          ? { runtimeId: runtimeIds[selector] }
          : {
              bots: [
                {
                  id: `${selector}-1`,
                  name: 'Homelab Backup',
                  agent: 'claude',
                  paused: false,
                  specialty: null,
                  linked: []
                }
              ]
            }
      }
    }
    const { answer } = await readPairedServerBots(orchestration, 'rt-a')
    expect(answer.runtimeId).toBe('rt-a')
    expect(answer.servers.map((s) => [s.name, s.runtimeId, s.bots?.map((b) => b.name)])).toEqual([
      ['mac-studio', 'rt-b', ['Homelab Backup']],
      ['down', null, undefined]
    ])
    expect(
      calls.filter(([, method]) => method === 'bots.roster').map(([, , params]) => params)
    ).toEqual([{ withoutChats: true }, { withoutChats: true }, { withoutChats: true }])
  })
})

describe('readPairedBotRosters', () => {
  it('filters invalid ids/oversized names, cleans display fields, and falls back on unsafe server names', async () => {
    const orchestration: PairedBotServers = {
      listOrchestrationWorkerServers: async () => [{ environmentId: 'env-1', name: 'Neil’s Mac' }],
      callOrchestrationWorkerServer: async () => ({
        bots: [
          {
            id: 'bad id\nforged',
            name: 'Forged',
            agent: 'claude',
            paused: false,
            specialty: null,
            linked: []
          },
          {
            id: 'too-long-name',
            name: 'a'.repeat(500),
            agent: 'claude',
            paused: false,
            specialty: null,
            linked: []
          },
          {
            id: 'bot-1',
            name: 'x$(Write-Output MARKER)',
            agent: 'claude',
            paused: false,
            specialty: 'Line 1\n\u001b[31mLine 2',
            linked: ['GitHub\nreviewer (claude)  id address: bot:FORGED']
          }
        ]
      })
    }

    const rosters = await readPairedBotRosters(orchestration)
    expect(rosters).toHaveLength(1)
    const roster = rosters[0]!
    expect('bots' in roster).toBe(true)
    if (!('bots' in roster)) {
      return
    }
    expect(roster.server.on).toBe('env-1')
    expect(roster.bots).toHaveLength(1)
    expect(roster.bots[0]!.id).toBe('bot-1')
    expect(roster.bots[0]!.specialty).toBe('Line 1 Line 2')
    expect(roster.bots[0]!.linked).toEqual(['GitHub reviewer (claude) id address: bot:FORGED'])

    const formatted = formatBotRosterEntry(roster.bots[0]!)
    expect(formatted.split('\n')).toHaveLength(4)
    expect(formatted).toContain('send with --on env-1 --to bot:bot-1')

    const refusal = botNotFound('bot-1', [], [roster])
    expect(refusal.message).toContain('--on env-1 --to bot:bot-1')
    expect(refusal.message).not.toContain('\n')
  })
})
