import { describe, expect, it } from 'vitest'
import { resolveCycledSidebarStop } from '@/components/sidebar/worktree-list/navigation/sidebar-section-keyboard-cycle'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  getBotSidebarListRows,
  getVisibleBotSidebarEntries
} from '../../../../shared/bots/bot-sidebar-group-rows'
import { planBotsCycleRows } from './bots-keyboard-cycle-rows'

const bot = (id: string, hostId: ExecutionHostId = 'local') => ({
  kind: 'bot' as const,
  id: `${hostId}/${id}`,
  bot: { id, hostId },
  home: { id: `home-${id}` }
})

const group = (id: string, ...members: ReturnType<typeof bot>[]) => ({
  kind: 'group' as const,
  id: `local/${id}`,
  group: members.map((member) => member.id),
  home: { id: `home-${id}` },
  members,
  open: true
})

describe('planBotsCycleRows', () => {
  const scout = bot('scout')
  const lead = bot('lead')
  const qa = bot('qa')
  const list = getBotSidebarListRows(
    [bot('solo'), scout, group('release', qa), qa, group('research', lead, scout), lead],
    (keys) => keys,
    'local/research'
  )

  it('steps through open members in room order, then ungrouped bots, skipping folded members and group rows', () => {
    expect(planBotsCycleRows(getVisibleBotSidebarEntries(list)).map((row) => row.entryKey)).toEqual(
      ['local/lead', 'local/scout', 'local/solo']
    )
  })

  it('stops at the first visible copy of a bot and keeps its namesake on another computer', () => {
    const rows = planBotsCycleRows(
      getVisibleBotSidebarEntries([
        group('research', scout, lead),
        group('release', qa, scout, bot('scout', 'runtime:server-1'))
      ])
    )
    expect(rows.map((row) => [row.entryKey, row.worktreeId, row.executionHostId])).toEqual([
      ['local/scout', 'folder:home-scout', 'local'],
      ['local/lead', 'folder:home-lead', 'local'],
      ['local/qa', 'folder:home-qa', 'local'],
      ['runtime:server-1/scout', 'folder:home-scout', 'runtime:server-1']
    ])
  })

  it('enters at the first stop going down or the last going up when a fold hides the active bot', () => {
    const botsEntries = planBotsCycleRows(getVisibleBotSidebarEntries(list)).map((row) => ({
      ...row,
      open: () => true
    }))
    const step = (direction: 'up' | 'down') =>
      resolveCycledSidebarStop({
        rows: [],
        pinnedDisplayPolicy: 'single-location',
        activeWorktreeId: 'folder:home-qa',
        activeWorkspaceExecutionHostId: 'local',
        lastActiveWorkspace: null,
        navHistory: [],
        navHistoryIndex: -1,
        direction,
        botsEntries,
        botsFirst: true,
        projectsShown: false
      })
    expect(step('down')).toMatchObject({ section: 'bots', entry: { entryKey: 'local/lead' } })
    expect(step('up')).toMatchObject({ section: 'bots', entry: { entryKey: 'local/solo' } })
  })
})
