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

function fileLinkFixture(filePath: string, pathKind: 'file' | 'directory' | 'missing') {
  return defineFixture({
    width: 480,
    setup: () => {
      window.api.fs.stat = async () => {
        if (pathKind === 'missing') {
          throw new Error('ENOENT: no such file or directory')
        }
        return { size: 0, isDirectory: pathKind === 'directory', mtime: 1 }
      }
    },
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
              filePath,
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
}

export const fileDiff = fileLinkFixture('/repo/quota_test.go', 'file')
export const directory = fileLinkFixture('/repo/src', 'directory')
export const deletedFile = fileLinkFixture('/repo/deleted.go', 'missing')
