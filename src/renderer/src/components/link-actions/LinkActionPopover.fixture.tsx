import type { Worktree } from '../../../../shared/worktree/types'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { buildFileLinkActions } from '../terminal-pane/links/files/terminal-file-link-actions'
import { LinkActionPopover } from './LinkActionPopover'

const worktree: Worktree = {
  id: 'repo::/repo',
  repoId: 'repo',
  hostId: 'local',
  path: '/repo',
  displayName: 'feature',
  branch: 'feature',
  head: 'abc123',
  isBare: false,
  isMainWorktree: false,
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

export const fileDiff = defineFixture({
  width: 480,
  store: {
    repos: [{ id: 'repo', path: '/repo', displayName: 'repo', badgeColor: '', addedAt: 1 }],
    worktreesByRepo: { repo: [worktree] }
  },
  render: () => (
    <div className="h-72 bg-background">
      <LinkActionPopover
        request={{
          anchorX: 24,
          anchorY: 260,
          restoreFocus: () => {},
          ...buildFileLinkActions(
            '/repo/quota_test.go',
            null,
            null,
            { worktreeId: worktree.id, worktreePath: worktree.path, omitOpenInNewTab: true },
            { kind: 'local' }
          )
        }}
        onClose={() => {}}
        onOpenSettings={null}
      />
    </div>
  )
})
