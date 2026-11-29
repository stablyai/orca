import { describe, expect, it } from 'vitest'
import type { HostSectionRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import {
  clearBotsKeyboardCycleEntries,
  publishBotsKeyboardCycleEntries,
  readBotsKeyboardCycleEntries,
  type BotsKeyboardCycleEntry
} from './bots-keyboard-cycle-entries'
import { resolveCycledSidebarStop, type SidebarCycleStop } from './sidebar-section-keyboard-cycle'
import { resolveCycledWorkspaceRow } from './worktree-keyboard-cycle'

function makeWorktree(id: string): Worktree {
  return {
    id,
    repoId: 'repo-1',
    path: `/repo/${id}`,
    head: 'abc123',
    branch: id,
    isBare: false,
    isMainWorktree: false,
    displayName: id,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1
  }
}

function projectRow(id: string): HostSectionRow {
  return {
    type: 'item',
    rowKey: `row:${id}`,
    sectionKey: 'repo-1',
    worktree: makeWorktree(id),
    repo: undefined,
    depth: 0,
    groupDepth: 0,
    isLastLineageChild: false,
    lineageChildCount: 0
  }
}

function botEntry(
  homeId: string,
  executionHostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
): BotsKeyboardCycleEntry {
  return { worktreeId: `folder:${homeId}`, executionHostId, open: () => true }
}

const projects = [projectRow('p1'), projectRow('p2')]
const bots = [botEntry('bot-a'), botEntry('bot-b')]

function step(args: {
  active: string
  direction: 'up' | 'down'
  botsEntries?: readonly BotsKeyboardCycleEntry[]
  botsFirst?: boolean
  projectsShown?: boolean
  activeHostId?: ExecutionHostId | null
}): SidebarCycleStop | null {
  return resolveCycledSidebarStop({
    rows: projects,
    pinnedDisplayPolicy: 'single-location',
    activeWorktreeId: args.active,
    activeWorkspaceExecutionHostId:
      args.activeHostId === undefined ? LOCAL_EXECUTION_HOST_ID : args.activeHostId,
    lastActiveWorkspace: null,
    navHistory: [],
    navHistoryIndex: -1,
    direction: args.direction,
    botsEntries: args.botsEntries ?? bots,
    botsFirst: args.botsFirst ?? true,
    projectsShown: args.projectsShown ?? true
  })
}

function landedOn(stop: SidebarCycleStop | null): string | null {
  if (!stop) {
    return null
  }
  return stop.section === 'bots' ? stop.entry.worktreeId : stop.row.worktree.id
}

describe('resolveCycledSidebarStop', () => {
  it('returns from Projects to the Bots row it left (Bots above Projects)', () => {
    expect(landedOn(step({ active: 'folder:bot-b', direction: 'down' }))).toBe('p1')
    expect(landedOn(step({ active: 'p1', direction: 'up' }))).toBe('folder:bot-b')
    expect(landedOn(step({ active: 'folder:bot-b', direction: 'up' }))).toBe('folder:bot-a')
  })

  it('wraps from either end of the sidebar into the other section', () => {
    expect(landedOn(step({ active: 'p2', direction: 'down' }))).toBe('folder:bot-a')
    expect(landedOn(step({ active: 'folder:bot-a', direction: 'up' }))).toBe('p2')
  })

  it('follows the screen order when Projects sits above Bots', () => {
    expect(landedOn(step({ active: 'p2', direction: 'down', botsFirst: false }))).toBe(
      'folder:bot-a'
    )
    expect(landedOn(step({ active: 'folder:bot-a', direction: 'up', botsFirst: false }))).toBe('p2')
    expect(landedOn(step({ active: 'folder:bot-b', direction: 'down', botsFirst: false }))).toBe(
      'p1'
    )
  })

  it('cycles Bots alone while Projects is folded', () => {
    expect(
      landedOn(step({ active: 'folder:bot-b', direction: 'down', projectsShown: false }))
    ).toBe('folder:bot-a')
  })

  it('tells a paired server’s bot from a local one with the same home id', () => {
    const remote: ExecutionHostId = 'runtime:server-1'
    const entries = [botEntry('home'), botEntry('home', remote)]
    const stop = step({
      active: 'folder:home',
      activeHostId: remote,
      direction: 'down',
      botsEntries: entries
    })
    expect(landedOn(stop)).toBe('p1')
    const back = step({ active: 'p1', direction: 'up', botsEntries: entries })
    expect(back?.section === 'bots' ? back.entry.executionHostId : null).toBe(remote)
  })

  it('keeps one stop for a home both sections list, so the cycle cannot get stuck', () => {
    const rows = [projectRow('p1'), projectRow('folder:bot-a'), projectRow('p2')]
    const visited: (string | null)[] = []
    let active = 'p1'
    for (let index = 0; index < 4; index += 1) {
      const next = resolveCycledSidebarStop({
        rows,
        pinnedDisplayPolicy: 'single-location',
        activeWorktreeId: active,
        activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
        lastActiveWorkspace: null,
        navHistory: [],
        navHistoryIndex: -1,
        direction: 'down',
        botsEntries: [botEntry('bot-a')],
        botsFirst: true,
        projectsShown: true
      })
      active = landedOn(next) ?? active
      visited.push(active)
    }
    expect(visited).toEqual(['p2', 'folder:bot-a', 'p1', 'p2'])
  })

  it('steps nowhere while Projects is folded and Bots lists no row', () => {
    // The folded list stays mounted, so its rows still arrive; none of them is on screen.
    for (const direction of ['up', 'down'] as const) {
      expect(step({ active: 'p1', direction, botsEntries: [], projectsShown: false })).toBeNull()
      expect(
        step({ active: 'folder:bot-a', direction, botsEntries: [], projectsShown: false })
      ).toBeNull()
    }
  })

  it('is the Projects-only cycle when Bots lists nothing', () => {
    for (const active of ['p1', 'p2', 'folder:bot-a']) {
      for (const direction of ['up', 'down'] as const) {
        const projectsOnly = resolveCycledWorkspaceRow({
          rows: projects,
          pinnedDisplayPolicy: 'single-location',
          activeWorktreeId: active,
          activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
          lastActiveWorkspace: null,
          navHistory: [],
          navHistoryIndex: -1,
          direction
        })
        expect(landedOn(step({ active, direction, botsEntries: [] }))).toBe(
          projectsOnly?.worktree.id ?? null
        )
      }
    }
  })
})

describe('bots keyboard cycle entries', () => {
  it('lets only the publisher clear its rows', () => {
    const first = Symbol('first')
    const second = Symbol('second')
    publishBotsKeyboardCycleEntries(first, bots)
    publishBotsKeyboardCycleEntries(second, [bots[0]!])
    clearBotsKeyboardCycleEntries(first)
    expect(readBotsKeyboardCycleEntries()).toHaveLength(1)
    clearBotsKeyboardCycleEntries(second)
    expect(readBotsKeyboardCycleEntries()).toHaveLength(0)
  })
})
