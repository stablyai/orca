import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { AppState } from '@/store/types'
import type { DiffComment } from '../../../../../../shared/file-review/diff-comment-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { SourceControlNotesShelf } from './notes-shelf'

const REPO = 'repo-1'
const WT = `${REPO}::/work/feature`

function note(id: string, sentAt?: number): DiffComment {
  return {
    id,
    worktreeId: WT,
    filePath: 'src/app.ts',
    lineNumber: 12,
    body: id,
    createdAt: 1,
    side: 'modified',
    sentAt
  }
}

const NOTES = [
  note('Rename the submit handler'),
  note('Guard the empty list'),
  note('Tidy imports', 5)
]

const worktree: Worktree = {
  id: WT,
  repoId: REPO,
  path: '/work/feature',
  head: 'abc',
  branch: 'refs/heads/feature',
  isBare: false,
  isMainWorktree: false,
  displayName: 'feature',
  comment: '',
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 0,
  hostId: 'local',
  diffComments: NOTES
}

const repo: Repo = {
  id: REPO,
  path: '/work/repo',
  displayName: 'repo',
  badgeColor: '#000',
  addedAt: 0,
  executionHostId: 'local'
}

function Shelf(): React.JSX.Element {
  return (
    <SourceControlNotesShelf
      activeWorktreeId={WT}
      diffCommentsForActive={NOTES}
      diffCommentCount={NOTES.length}
      diffCommentsExpanded
      setDiffCommentsExpanded={() => {}}
      diffCommentsCopied={false}
      handleCopyDiffComments={async () => {}}
      setPendingDiffCommentsClear={() => {}}
      deleteDiffComment={async () => {}}
      handleOpenComment={() => {}}
    />
  )
}

const store = {
  activeWorktreeId: WT,
  activeWorkspaceExecutionHostId: 'local',
  activeGroupIdByWorktree: { [WT]: 'group-1' },
  repos: [repo],
  worktreesByRepo: { [REPO]: [worktree] }
} satisfies Partial<AppState>

export const standard = defineFixture({ width: 264, store, render: () => <Shelf /> })
export const narrow = defineFixture({ width: 220, store, render: () => <Shelf /> })
export const wide = defineFixture({ width: 340, store, render: () => <Shelf /> })
