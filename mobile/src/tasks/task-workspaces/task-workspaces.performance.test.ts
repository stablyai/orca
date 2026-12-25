// STA-32756 (#77647): each Tasks row scanned every linked workspace while scrolling
// (6,000 checks for 20 visible rows and 90,000 across 300 rows with 300 linked workspaces).
// Reverting to a per-row linear scan fails the exact attachment-read budgets below.
import { describe, expect, it } from 'vitest'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import { indexTaskWorkspaces, linkedTaskWorkspaces } from './task-workspaces'

function makeDataset(count: number): { rows: Worktree[]; tasks: TaskItem[] } {
  const rows: Worktree[] = []
  const tasks: TaskItem[] = []
  for (let i = 0; i < count; i += 1) {
    const repoId = `repo-${i % 10}`
    const kind = i % 4
    const baseRow: Worktree = {
      worktreeId: `wt-${i}`,
      repoId,
      repo: repoId,
      branch: `branch-${i}`,
      displayName: `wt-${i}`,
      path: `/w/wt-${i}`,
      liveTerminalCount: 0,
      hasAttachedPty: false,
      unread: false,
      isPinned: false,
      linkedPR: null
    }
    if (kind === 0) {
      const url = `https://github.com/acme/${repoId}/pull/${i + 1}`
      rows.push({ ...baseRow, linkedPR: { number: i + 1, state: 'open', url } })
      tasks.push({
        key: `gh-${i}`,
        provider: 'github',
        title: `PR ${i + 1}`,
        subtitle: '',
        status: 'open',
        updatedAt: '',
        source: {
          id: `${i}`,
          type: 'pr',
          number: i + 1,
          title: `PR ${i + 1}`,
          state: 'open',
          url,
          labels: [],
          updatedAt: '',
          author: null,
          repoId,
          repoName: repoId
        }
      })
    } else if (kind === 1) {
      const url = `https://gitlab.com/acme/${repoId}/-/merge_requests/${i + 1}`
      rows.push({
        ...baseRow,
        linkedItems: [{ provider: 'gitlab', type: 'mr', number: i + 1, title: '', url }]
      })
      tasks.push({
        key: `gl-${i}`,
        provider: 'gitlab',
        title: `MR ${i + 1}`,
        subtitle: '',
        status: 'opened',
        updatedAt: '',
        source: {
          id: `${i}`,
          type: 'mr',
          number: i + 1,
          title: `MR ${i + 1}`,
          state: 'opened',
          url,
          labels: [],
          updatedAt: '',
          author: null,
          repoId,
          repoName: repoId
        }
      })
    } else if (kind === 2) {
      const identifier = `ENG-${i + 1}`
      rows.push({
        ...baseRow,
        linkedItems: [
          {
            provider: 'linear',
            type: 'issue',
            number: 0,
            title: '',
            linearIdentifier: identifier,
            linearWorkspaceId: 'ws-1'
          }
        ]
      })
      tasks.push({
        key: `lin-${i}`,
        provider: 'linear',
        title: identifier,
        subtitle: '',
        status: 'Todo',
        updatedAt: '',
        source: {
          id: `${i}`,
          identifier,
          workspaceId: 'ws-1',
          title: identifier,
          url: `https://linear.app/acme/issue/${identifier}`,
          state: { name: 'Todo', type: 'unstarted', color: '#000' },
          team: { id: 't1', name: 'Eng', key: 'ENG' },
          labels: [],
          priority: 0,
          updatedAt: ''
        }
      })
    } else {
      const key = `OPS-${i + 1}`
      const url = `https://site-${i % 3}.atlassian.net/browse/${key}`
      rows.push({
        ...baseRow,
        linkedItems: [
          { provider: 'jira', type: 'issue', number: 0, title: '', url, jiraIdentifier: key }
        ]
      })
      tasks.push({
        key: `jira-${i}`,
        provider: 'jira',
        title: key,
        subtitle: '',
        status: 'To Do',
        updatedAt: '',
        source: {
          id: `${i}`,
          key,
          title: key,
          url,
          project: { id: '1', key: 'OPS', name: 'Ops' },
          issueType: { id: '1', name: 'Task' },
          status: { id: '1', name: 'To Do', categoryKey: 'new', categoryName: 'To Do' },
          labels: [],
          createdAt: '',
          updatedAt: ''
        }
      })
    }
  }
  return { rows, tasks }
}

describe('indexTaskWorkspaces performance contract (STA-32756 / #77647)', () => {
  it('indexes 300 linked workspaces once and resolves 20 visible rows and all 300 rows without re-scanning workspaces', () => {
    const count = 300
    const { rows, tasks } = makeDataset(count)
    let attachmentReads = 0
    const workspaces = linkedTaskWorkspaces(rows).map(
      (workspace) =>
        new Proxy(workspace, {
          get(target, prop, receiver) {
            if (prop === 'attachments') {
              attachmentReads += 1
            }
            return Reflect.get(target, prop, receiver)
          }
        })
    )

    const workspaceFor = indexTaskWorkspaces(workspaces)
    // One O(W) indexing pass over the 300 linked workspaces.
    expect(attachmentReads).toBe(300)

    attachmentReads = 0
    for (let i = 0; i < 20; i += 1) {
      expect(workspaceFor(tasks[i]!)?.worktreeId).toBe(`wt-${i}`)
    }
    // Before fix: 20 visible rows x 300 workspaces = 6,000 attachment scans.
    expect(attachmentReads).toBe(0)

    for (let i = 0; i < count; i += 1) {
      expect(workspaceFor(tasks[i]!)?.worktreeId).toBe(`wt-${i}`)
    }
    // Before fix: 300 tasks x 300 workspaces = 90,000 attachment scans.
    expect(attachmentReads).toBe(0)
  })
})
