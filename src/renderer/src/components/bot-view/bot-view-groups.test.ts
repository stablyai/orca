import { describe, expect, it } from 'vitest'
import type { BotPreviewSignal } from '../../../../shared/bots/bot-collapsed-preview'
import type { WorktreeStatus } from '../../../../shared/worktree/row-display/worktree-status-rollup'
import { botViewGroups } from './bot-view-groups'

const fact = (name: string, sortSignal: BotPreviewSignal, status: WorktreeStatus = 'inactive') => ({
  name,
  sortSignal,
  status
})
const names = (facts: readonly { name: string }[]) => facts.map((entry) => entry.name)

describe('botViewGroups', () => {
  it('puts bots that need the owner before working ones, each in saved order', () => {
    const groups = botViewGroups([
      fact('a', 'working'),
      fact('b', 'attention'),
      fact('c', null),
      fact('d', 'working'),
      fact('e', 'attention')
    ])
    expect(names(groups.active)).toEqual(['b', 'e', 'a', 'd'])
  })

  it('keeps unread bots apart and folds the rest into quiet', () => {
    const groups = botViewGroups([fact('a', 'unread'), fact('b', null), fact('c', 'unread')])
    expect(names(groups.active)).toEqual([])
    expect(names(groups.unread)).toEqual(['a', 'c'])
    expect(names(groups.quiet)).toEqual(['b'])
  })

  it('keeps a bot with a new reply among the working ones while it still works', () => {
    const groups = botViewGroups([
      fact('a', 'unread', 'working'),
      fact('b', 'attention'),
      fact('c', 'unread', 'done')
    ])
    expect(names(groups.active)).toEqual(['b', 'a'])
    expect(names(groups.unread)).toEqual(['c'])
  })
})
