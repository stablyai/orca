import { describe, expect, it } from 'vitest'
import { getBotGroupOpenKey } from '../../../src/shared/sidebar-list/sections/group-keys'
import type { Worktree } from '../worktree/workspace-list/workspace-list-types'
import type { DrawnBotEntry } from './host-bot-drawn-entry'
import { foldHostBotGroups } from './host-bot-group-fold'

const activity = { asleep: false, needsYou: false, activityAt: 0 }

function row(key: string): Worktree {
  return {
    worktreeId: key,
    repoId: 'repo',
    repo: 'repo',
    branch: key,
    displayName: key,
    path: `/r/${key}`,
    liveTerminalCount: 0,
    hasAttachedPty: false,
    unread: false,
    isPinned: false,
    linkedPR: null
  }
}

function bot(key: string): DrawnBotEntry {
  return {
    key,
    entry: { kind: 'bot', bot: { name: key, paused: false } },
    items: [{ row: row(key), view: { sectionListKey: `bot:${key}` } }],
    activity,
    live: false
  }
}

function group(key: string, memberKeys: string[]): DrawnBotEntry {
  return {
    key,
    entry: { kind: 'group', group: { name: key }, memberKeys },
    items: [{ row: row(key), view: { sectionListKey: `group:${key}` } }],
    activity,
    live: false
  }
}

const names = (entries: DrawnBotEntry[]) =>
  entries.map(({ items }) => items.map((item) => item.row.displayName))

describe('foldHostBotGroups', () => {
  // Sorted with a member first, as recent activity can sort them.
  const arranged = [
    bot('local/acme'),
    bot('local/personal'),
    group('local/clients', ['local/zeta', 'local/acme', 'local/gone']),
    bot('local/zeta')
  ]

  it('lists members only under their folded group, and bots in no group after it', () => {
    const folded = foldHostBotGroups(arranged, new Set())
    expect(names(folded)).toEqual([['local/clients'], ['local/personal']])
    expect(folded[0].items[0].view.botGroupFold).toEqual({
      key: 'local/clients',
      open: false,
      count: 2
    })
  })

  it('unfolds the open group to its members in the room order', () => {
    const open = foldHostBotGroups(arranged, new Set([getBotGroupOpenKey('local/clients')]))
    expect(names(open)).toEqual([['local/clients', 'local/zeta', 'local/acme'], ['local/personal']])
    expect(open[0].items[1].view.botGroupMember).toBe(true)
  })
})
