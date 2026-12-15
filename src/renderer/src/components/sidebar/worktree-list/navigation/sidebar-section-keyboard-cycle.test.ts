import { describe, expect, it } from 'vitest'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { HostSectionRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { BotsKeyboardCycleEntry } from './bots-keyboard-cycle-entries'
import {
  isSidebarCycleOriginCurrent,
  resolveCycledSidebarStop,
  shouldDropSidebarKeyboardPreview,
  type SidebarCycleStop
} from './sidebar-section-keyboard-cycle'

const LOCAL: ExecutionHostId = 'local'

function projectRow(id: string): HostSectionRow {
  return {
    type: 'item',
    rowKey: `row:${id}`,
    sectionKey: 'repo-1',
    worktree: makeWorktree({ id, repoId: 'repo-1' }),
    repo: undefined,
    depth: 0,
    groupDepth: 0,
    isLastLineageChild: false,
    lineageChildCount: 0
  }
}

function botRow(
  worktreeId: string,
  executionHostId: ExecutionHostId = LOCAL
): BotsKeyboardCycleEntry {
  return {
    entryKey: `${executionHostId}/${worktreeId}`,
    worktreeId,
    executionHostId,
    open: () => true
  }
}

type Sidebar = {
  bots: readonly BotsKeyboardCycleEntry[]
  projects: readonly HostSectionRow[]
  botsFirst: boolean
  projectsShown?: boolean
  skip?: ReadonlySet<string>
}

function step(
  sidebar: Sidebar,
  from: { id: string; host: ExecutionHostId },
  direction: 'up' | 'down'
): SidebarCycleStop | null {
  return resolveCycledSidebarStop({
    rows: sidebar.projects,
    pinnedDisplayPolicy: 'single-location',
    activeWorktreeId: from.id,
    activeWorkspaceExecutionHostId: from.host,
    lastActiveWorkspace: null,
    navHistory: [],
    navHistoryIndex: -1,
    direction,
    botsEntries: sidebar.bots,
    botsFirst: sidebar.botsFirst,
    projectsShown: sidebar.projectsShown ?? true,
    skipIdentities: sidebar.skip
  })
}

function at(stop: SidebarCycleStop): { id: string; host: ExecutionHostId } {
  if (stop.section === 'bots') {
    return { id: stop.entry.worktreeId, host: stop.entry.executionHostId }
  }
  if (stop.section === 'project-window') {
    throw new Error(`unexpected project-window stop ${stop.windowKey}`)
  }
  return { id: stop.row.worktree.id, host: LOCAL }
}

/** Where repeated presses land, as `host/id`, until one returns to the start (at most 10). */
function walk(sidebar: Sidebar, start: string, direction: 'up' | 'down'): string[] {
  const landed: string[] = []
  let from = { id: start, host: LOCAL }
  for (let press = 0; press < 10; press += 1) {
    const stop = step(sidebar, from, direction)
    if (!stop) {
      break
    }
    from = at(stop)
    landed.push(`${from.host}/${from.id}`)
    if (from.id === start && from.host === LOCAL) {
      break
    }
  }
  return landed
}

describe('resolveCycledSidebarStop', () => {
  // A home also listed under Projects (Hide bot workspaces off) is one stop, where it shows first.
  const projects = [projectRow('p1'), projectRow('folder:a'), projectRow('p2')]
  const bots = [botRow('folder:a'), botRow('folder:c'), botRow('folder:b')]

  it('walks every row on screen once, in screen order, across both sections and back', () => {
    const botsAbove = { bots, projects, botsFirst: true }
    expect(walk(botsAbove, 'folder:a', 'down')).toEqual([
      'local/folder:c',
      'local/folder:b',
      'local/p1',
      'local/p2',
      'local/folder:a'
    ])
    expect(walk(botsAbove, 'folder:a', 'up')).toEqual([
      'local/p2',
      'local/p1',
      'local/folder:b',
      'local/folder:c',
      'local/folder:a'
    ])
    expect(walk({ bots, projects, botsFirst: false }, 'p1', 'down')).toEqual([
      'local/folder:a',
      'local/p2',
      'local/folder:c',
      'local/folder:b',
      'local/p1'
    ])
  })

  it('leaves a folded Projects section out, and steps nowhere when nothing is on screen', () => {
    expect(
      walk({ bots, projects, botsFirst: true, projectsShown: false }, 'folder:a', 'down')
    ).toEqual(['local/folder:c', 'local/folder:b', 'local/folder:a'])
    expect(
      step(
        { bots: [], projects, botsFirst: true, projectsShown: false },
        { id: 'p1', host: LOCAL },
        'down'
      )
    ).toBeNull()
  })

  it('steps past rows that failed to open', () => {
    const skip = new Set([`${LOCAL}|folder:c`])
    const landed = step(
      { bots, projects, botsFirst: true, skip },
      { id: 'folder:a', host: LOCAL },
      'down'
    )
    expect(landed && at(landed)).toEqual({ id: 'folder:b', host: LOCAL })

    const project = step(
      { bots: [], projects, botsFirst: true, skip: new Set([`${LOCAL}|folder:a`]) },
      { id: 'p1', host: LOCAL },
      'down'
    )
    expect(project && at(project)).toEqual({ id: 'p2', host: LOCAL })

    const everyRow = new Set(
      ['folder:a', 'folder:c', 'folder:b', 'p1', 'p2'].map((id) => `${LOCAL}|${id}`)
    )
    expect(
      step({ bots, projects, botsFirst: true, skip: everyRow }, { id: 'p1', host: LOCAL }, 'down')
    ).toBeNull()
  })

  it('keeps the same home id on two computers as two rows', () => {
    const remote: ExecutionHostId = 'runtime:server-1'
    const twoHosts = {
      bots: [botRow('folder:home'), botRow('folder:home', remote)],
      projects: [projectRow('p1')],
      botsFirst: true
    }
    expect(walk(twoHosts, 'folder:home', 'down')).toEqual([
      'runtime:server-1/folder:home',
      'local/p1',
      'local/folder:home'
    ])
  })
})

describe('isSidebarCycleOriginCurrent', () => {
  it('voids a hold once another input opens the same workspace id on another computer', () => {
    const from = { worktreeId: 'folder:home', executionHostId: LOCAL }
    expect(isSidebarCycleOriginCurrent(from, { ...from })).toBe(true)
    // Its commit must not pull the user back from the newer choice.
    expect(
      isSidebarCycleOriginCurrent(from, {
        worktreeId: 'folder:home',
        executionHostId: 'runtime:server-1'
      })
    ).toBe(false)
    expect(isSidebarCycleOriginCurrent(from, { worktreeId: 'p1', executionHostId: LOCAL })).toBe(
      false
    )
  })
})

it('drops a held preview when the last eligible sidebar row disappears', () => {
  const origin = { id: 'folder:a', host: LOCAL }
  const sidebar = { bots: [botRow('folder:a')], projects: [], botsFirst: true }
  const preview = step(sidebar, origin, 'down')
  const noStop = step({ ...sidebar, bots: [] }, origin, 'down')

  expect(shouldDropSidebarKeyboardPreview({ hasTarget: preview !== null, isRepeat: true })).toBe(
    false
  )
  expect(shouldDropSidebarKeyboardPreview({ hasTarget: noStop !== null, isRepeat: true })).toBe(
    true
  )
})
