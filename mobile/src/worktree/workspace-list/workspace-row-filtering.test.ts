import { expect, it } from 'vitest'
import type { RuntimeWorktreeAgentRow } from '../../../../src/shared/worktree/catalog/runtime-worktree-contracts'
import { NO_WORKSPACE_ROW_FILTERS } from '../../../../src/shared/workspace-view/workspace-row-filters'
import { buildSections } from './workspace-list-sections'
import { filterWorktrees } from './workspace-row-filtering'
import type { Worktree } from './workspace-list-types'

const DAY = 86_400_000
const NOW = 100 * DAY
const HIDE_INACTIVE = {
  ...NO_WORKSPACE_ROW_FILTERS,
  hideInactiveWorkspaces: true,
  inactiveWorkspaceDays: 7
}

function row(worktreeId: string, overrides: Partial<Worktree> = {}): Worktree {
  return {
    worktreeId,
    repoId: 'hogwarts',
    repo: 'hogwarts',
    branch: worktreeId,
    displayName: worktreeId,
    path: `/hogwarts/${worktreeId}`,
    liveTerminalCount: 0,
    hasAttachedPty: false,
    unread: false,
    isPinned: false,
    linkedPR: null,
    isMainWorktree: false,
    lastActivityAt: NOW - 8 * DAY,
    ...overrides
  }
}

function agent(overrides: Partial<RuntimeWorktreeAgentRow> = {}): RuntimeWorktreeAgentRow {
  return {
    paneKey: 'tab-hermione:1',
    parentPaneKey: null,
    state: 'waiting',
    agentType: null,
    prompt: '',
    taskTitle: null,
    displayName: null,
    lastAssistantMessage: null,
    toolName: null,
    toolInput: null,
    interrupted: false,
    stateStartedAt: 0,
    updatedAt: 0,
    ...overrides
  }
}

function names(rows: Worktree[]): string[] {
  return rows.map((w) => w.worktreeId)
}

it('keeps a row whose agent is still running, however stale its status', () => {
  const rows = [
    row('gryffindor', { agents: [agent({ hasLivePty: true })] }),
    row('slytherin', { agents: [agent({ state: 'done', hasLivePty: true })] }),
    row('ravenclaw', { agents: [agent()] })
  ]

  expect(
    names(filterWorktrees(rows, HIDE_INACTIVE, '', undefined, undefined, undefined, NOW))
  ).toEqual(['gryffindor'])
})

it('hides old rows but keeps the open one', () => {
  const rows = [
    row('gryffindor'),
    row('slytherin', { isActive: true }),
    row('ravenclaw', { lastActivityAt: NOW - DAY })
  ]

  expect(
    names(filterWorktrees(rows, HIDE_INACTIVE, '', undefined, undefined, undefined, NOW))
  ).toEqual(['slytherin', 'ravenclaw'])
})

it('lets a search find rows that "Hide inactive" hides', () => {
  const rows = [row('gryffindor'), row('hufflepuff')]

  expect(
    names(filterWorktrees(rows, HIDE_INACTIVE, 'huffle', undefined, undefined, undefined, NOW))
  ).toEqual(['hufflepuff'])
})

it('measures idle time from the clock it is given', () => {
  const rows = [row('gryffindor', { lastActivityAt: NOW - 6 * DAY })]

  expect(
    names(filterWorktrees(rows, HIDE_INACTIVE, '', undefined, undefined, undefined, NOW))
  ).toEqual(['gryffindor'])
  expect(
    names(filterWorktrees(rows, HIDE_INACTIVE, '', undefined, undefined, undefined, NOW + 2 * DAY))
  ).toEqual([])
})

it('plans the list by the clock its caller passes, so a cached plan still ages', () => {
  const sections = buildSections(
    (_key, fallback) => fallback,
    [row('gryffindor', { lastActivityAt: NOW - DAY })],
    'manual',
    HIDE_INACTIVE,
    '',
    'repo',
    new Set(),
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    NOW
  )

  expect(sections.flatMap((section) => section.data.map((item) => item.row.worktreeId))).toEqual([
    'gryffindor'
  ])
})
