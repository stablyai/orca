import { execFileSync } from 'node:child_process'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'

export function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    'git',
    ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'protocol.file.allow=always', ...args],
    { cwd, encoding: 'utf8', stdio: 'pipe' }
  )
}

// A task workspace `task-ws` whose single git member `web` is checked out at `root`.
export function companionStore(root: string) {
  const meta: WorktreeMeta = {
    displayName: 'task',
    comment: '',
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    isArchived: false,
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    lastActivityAt: 1,
    taskFolderMembers: [
      {
        memberId: 'web',
        displayName: 'web',
        kind: 'git',
        sourcePath: root,
        checkoutPath: root,
        relativePath: 'web'
      }
    ]
  }
  return {
    getWorktreeMetaForHost: (worktreeId: string) => (worktreeId === 'task-ws' ? meta : undefined)
  }
}
