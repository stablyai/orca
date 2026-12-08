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
  needsYou,
  dot: 'active' as const,
  unread: false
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
    expect(folded[0].fold?.needsYou).toBe(2)
  })

  it('ranks a group by its first member and carries that member’s activity signals', () => {
    const solo = bot('mac\nbot:personal', 'personal')
    const working = { ...bot('mac\nbot:acme', 'acme'), dot: 'working' as const, unread: true }
    const folded = foldHomeBotRows([clients, solo, working], null)

    expect(keys(folded)).toEqual([['mac\nbot:personal'], ['mac\ngroup:clients']])
    expect(folded[1].fold).toEqual({
      open: false,
      count: 1,
      needsYou: 0,
      dot: 'working',
      unread: true
    })
  })

  it('unfolds the open group to its members in the room order', () => {
    expect(keys(foldHomeBotRows(rows, 'mac\ngroup:clients'))).toEqual([
      ['mac\ngroup:clients', 'mac\nbot:zeta', 'mac\nbot:acme', 'srv\nbot:ops'],
      ['mac\nbot:personal']
    ])
  })

  it('keeps the open host’s Items, open threads and members in order when group ids collide', () => {
    const local = {
      ...clients,
      itemsNeedingYou: 2,
      group: {
        ...clients.group,
        threads: [
          { id: 'closed', createdAt: 0, members: [], title: 'Closed' },
          { id: 'open', createdAt: 0, members: [], title: 'Notes' }
        ]
      }
    }
    const server = {
      ...clients,
      executionHost: 'runtime:srv' as const,
      key: 'srv\ngroup:clients',
      group: { members: [{ botId: 'acme', sessionId: 'server-acme-room' }] }
    }
    const entries = [
      ...rows.filter((row) => row !== clients),
      local,
      server,
      bot('srv\nbot:acme', 'acme', 0, { pairedHostId: 'mac', executionHost: 'runtime:srv' })
    ]
    const open = foldHomeBotRows(entries, local.key, new Set(['closed']))
    expect(
      open.map(({ row, children, members }) => [
        row.key,
        ...(children ?? []).map((child) => (child.kind === 'items' ? child.needsYou : child.title)),
        ...members.map((member) => member.key)
      ])
    ).toEqual([
      ['mac\ngroup:clients', 2, 'Notes', 'mac\nbot:zeta', 'mac\nbot:acme', 'srv\nbot:ops'],
      ['mac\nbot:personal'],
      ['srv\ngroup:clients']
    ])
  })
})
