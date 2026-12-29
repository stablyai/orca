import { expect, it } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { buildGroupedThreadRows } from './thread-groups'
import type { SidebarThread } from './thread-history'

const REPO_A: Repo = {
  id: 'repo-a',
  path: '/projects/repo-a',
  displayName: 'Repo A',
  badgeColor: 'var(--muted-foreground)',
  addedAt: 0
}

function makeThread(index: number, repo: Repo = REPO_A): SidebarThread {
  const paneKey = `thread-${index}`
  const worktreeId = `${repo.id}-wt-${index}`
  return {
    paneKey,
    paneTitle: `Thread ${index}`,
    worktree: makeWorktree({
      id: worktreeId,
      repoId: repo.id,
      displayName: `wt-${index}`,
      branch: `wt-${index}`
    }),
    repo,
    tab: {
      id: `tab-${index}`,
      ptyId: null,
      worktreeId,
      title: 'codex',
      customTitle: null,
      color: null,
      sortOrder: index,
      createdAt: index
    },
    agentType: 'codex',
    currentAgentState: null,
    currentAgentEntry: null,
    responsePreview: '',
    latestTimestamp: 1000 - index,
    latestEvent: null,
    events: [],
    unread: false
  }
}

it('tracks the selected pane when its thread and project arrive in separate updates', () => {
  const group = (orderedRows: SidebarThread[]) =>
    buildGroupedThreadRows({
      orderedRows,
      current: new Map(),
      groupBy: 'project',
      collapsedGroups: new Set(),
      selectedKey: 'thread-1',
      labels: { home: 'Home', fallback: 'Other' }
    })

  const thread = makeThread(1)
  expect(group([])).toMatchObject({ activeRowKey: undefined, selectedGroupKey: undefined })
  expect(group([{ ...thread, repo: null }])).toMatchObject({
    activeRowKey: 'thread-1',
    selectedGroupKey: 'workspace:local:repo-a-wt-1'
  })
  expect(group([thread])).toMatchObject({
    activeRowKey: 'thread-1',
    selectedGroupKey: 'project:local:repo-a'
  })
})

it('keeps the selected thread and its group distinct from the same project on another host', () => {
  const selected = makeThread(1)
  const remote = makeThread(2, { ...REPO_A, connectionId: 'server' })
  const input = {
    orderedRows: [makeThread(0), selected.paneKey, remote],
    current: new Map([[selected.paneKey, selected]]),
    groupBy: 'project' as const,
    selectedKey: 'thread-1',
    labels: { home: 'Home', fallback: 'Other' }
  }
  const collapsed = buildGroupedThreadRows({
    ...input,
    collapsedGroups: new Set(['threads-group:project:project:local:repo-a'])
  })

  expect(collapsed.rows[0]).toMatchObject({
    kind: 'group-header',
    key: 'group:project:local:repo-a',
    collapsed: true,
    containsSelected: true
  })
  expect(collapsed.rows[1]).toMatchObject({
    kind: 'group-header',
    key: 'group:project:ssh:server:repo-a',
    collapsed: false,
    containsSelected: false
  })
  expect(collapsed.activeRowKey).toBe('group:project:local:repo-a')

  const expanded = buildGroupedThreadRows({ ...input, collapsedGroups: new Set() })
  expect(expanded.rows[0]).toMatchObject({
    kind: 'group-header',
    collapsed: false,
    containsSelected: false
  })
  expect(expanded.activeRowKey).toBe('thread-1')
  expect(expanded.headerKeys).toEqual(
    new Set(['group:project:local:repo-a', 'group:project:ssh:server:repo-a'])
  )
})
