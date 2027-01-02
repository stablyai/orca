import { describe, expect, it } from 'vitest'
import { formatBotRosterEntry } from '#shared/bot-roster'
import { botNotFound } from '../requests/bot-request-policy'
import { notifyRuntimeEnvironmentRemoved } from '../../runtime/environments/catalog/runtime-environment-removal-hooks'
import {
  pairedBotRosterCache,
  readPairedBotRosters,
  type PairedBotServers
} from './paired-bot-rosters'

describe('readPairedBotRosters', () => {
  it('reads only model and effort and keeps bots whose launch data is missing or invalid', async () => {
    const bot = { name: 'Scout', agent: 'codex', paused: false, specialty: null, linked: [] }
    const [roster] = await readPairedBotRosters({
      listOrchestrationWorkerServers: async () => [{ environmentId: 'env-1', name: 'Build' }],
      callOrchestrationWorkerServer: async () => ({
        bots: [
          { ...bot, id: 'old' },
          { ...bot, id: 'defaults', launch: null },
          { ...bot, id: 'invalid', launch: { model: 'model\nforged' } },
          {
            ...bot,
            id: 'new',
            launch: { model: 'm', options: { effort: 'high', other: 'private' } }
          }
        ]
      })
    })
    const bots = roster && 'bots' in roster ? roster.bots : []
    expect(bots.map((entry) => [entry.id, entry.launch])).toEqual([
      ['old', undefined],
      ['defaults', null],
      ['invalid', undefined],
      ['new', { model: 'm', options: { effort: 'high' } }]
    ])
  })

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

  it('keeps a bot on a custom ACP agent and drops one whose agent is not an agent ID', async () => {
    const agents = ['claude', 'my-acp', 'bad agent\n\u001b[31mforged']
    const rosters = await readPairedBotRosters({
      listOrchestrationWorkerServers: async () => [{ environmentId: 'env-1', name: 'Laptop' }],
      callOrchestrationWorkerServer: async () => ({
        bots: agents.map((agent, index) => ({
          id: `bot-${index}`,
          name: `Bot ${index}`,
          agent,
          paused: false,
          specialty: null,
          linked: []
        }))
      })
    })

    expect(rosters).toMatchObject([{ bots: [{ agent: 'claude' }, { agent: 'my-acp' }] }])
  })
})

describe('the address of a bot that moved away', () => {
  const entry = (id: string, name: string) => ({
    id,
    name,
    agent: 'claude',
    paused: false,
    specialty: null,
    linked: []
  })
  const serving = (name: string, bots: unknown[]): PairedBotServers => ({
    listOrchestrationWorkerServers: async () => [{ environmentId: 'env-1', name }],
    callOrchestrationWorkerServer: async () => ({ bots })
  })
  const moved = [{ id: 'bot-1', name: 'Wren', label: 'Mac mini' }]
  const told = (paired: Parameters<typeof botNotFound>[2]) =>
    botNotFound('Wren', [], paired, moved).message

  // By its old name, the mail would reach the other Wren.
  it('finds it by id, under the name and on the computer it has now', async () => {
    const servers = serving('Studio', [entry('bot-2', 'Wren'), entry('bot-1', 'Falcon')])
    const cache = pairedBotRosterCache(servers)
    cache.remember(await readPairedBotRosters(servers), { complete: true })
    expect(told(cache.lastRead())).toBe(
      'Wren moved to Studio and is called Falcon there: use --on Studio --to bot:bot-1.'
    )
  })

  it('offers no address on a computer that was unpaired, also while its bots were being read', async () => {
    const servers = serving('Mac mini', [entry('bot-1', 'Wren')])
    const cache = pairedBotRosterCache(servers)
    cache.remember(await readPairedBotRosters(servers), { complete: true })
    expect(told(cache.lastRead())).toContain("--on 'Mac mini' --to bot:bot-1")
    notifyRuntimeEnvironmentRemoved('env-1')
    expect(told(cache.lastRead())).not.toContain('--on')

    const answer = Promise.withResolvers<unknown>()
    const slow = pairedBotRosterCache({
      ...servers,
      callOrchestrationWorkerServer: () => answer.promise
    })
    await slow.read(new Set(['env-1']))
    notifyRuntimeEnvironmentRemoved('env-1')
    answer.resolve({ bots: [entry('bot-1', 'Wren')] })
    await new Promise((resolve) => setImmediate(resolve))
    expect(slow.lastRead()).toEqual([])
  })
})
