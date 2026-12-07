import { describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import { foldHomeBotRows } from './home-bot-group-fold'

type Place = { pairedHostId: string; executionHost: ExecutionHostId }
const mac: Place = { pairedHostId: 'mac', executionHost: LOCAL_EXECUTION_HOST_ID }
const bot = (key: string, id: string, needsYou = 0, place: Place = mac) => ({
  key,
  ...place,
  kind: 'bot' as const,
  bot: { id },
  needsYou
})
const clients = {
  key: 'mac\ngroup:clients',
  ...mac,
  kind: 'group' as const,
  group: {
    members: [
      { botId: 'zeta', sessionId: 'zeta-room' },
      { botId: 'acme', sessionId: 'acme-room' }
    ],
    remoteMembers: [
      {
        environmentId: 'srv',
        botId: 'ops',
        chatSessionId: 'ops-home',
        computer: 'Server',
        joinedAfter: 0,
        name: 'Ops',
        avatar: null,
        agent: 'codex' as const
      }
    ]
  },
  needsYou: 0
}
// Home's order, needs you first: a member ranks above its group and an ungrouped bot.
const rows = [
  bot('mac\nbot:acme', 'acme', 2),
  bot('mac\nbot:personal', 'personal'),
  clients,
  bot('srv\nbot:ops', 'ops', 0, { pairedHostId: 'mac', executionHost: 'runtime:srv' }),
  bot('mac\nbot:zeta', 'zeta')
]
type Block = { row: { key: string }; members: readonly { key: string }[] }
const keys = (blocks: readonly Block[]) =>
  blocks.map((block) => [block.row.key, ...block.members.map((member) => member.key)])

describe('foldHomeBotRows', () => {
  it('lists members, a relayed server’s too, only under their group, in its first member’s place', () => {
    const folded = foldHomeBotRows(rows, null)
    expect(keys(folded)).toEqual([['mac\ngroup:clients'], ['mac\nbot:personal']])
    expect(folded[0].fold).toEqual({ open: false, count: 3, needsYou: 2 })
  })

  it('unfolds the open group to its members in the room order', () => {
    expect(keys(foldHomeBotRows(rows, 'mac\ngroup:clients'))).toEqual([
      ['mac\ngroup:clients', 'mac\nbot:zeta', 'mac\nbot:acme', 'srv\nbot:ops'],
      ['mac\nbot:personal']
    ])
  })
})
