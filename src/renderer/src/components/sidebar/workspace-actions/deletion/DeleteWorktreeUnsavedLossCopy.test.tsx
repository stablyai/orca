// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { DeleteWorktreeChangesSummary } from './DeleteWorktreeChangesSummary'
import { DeleteWorktreeLineageReview } from './DeleteWorktreeLineageReview'
import { DeleteWorktreeLineageRow, type WorktreeReviewRow } from './DeleteWorktreeLineageRow'

afterEach(cleanup)

const folderRepo: Repo = {
  id: 'notes',
  path: '/Users/me/notes',
  displayName: 'notes',
  badgeColor: '',
  addedAt: 1,
  kind: 'folder'
}

function makeWorktree(name: string): Worktree {
  return {
    id: `${folderRepo.id}::/Users/me/notes/${name}`,
    repoId: folderRepo.id,
    path: `/Users/me/notes/${name}`,
    displayName: name,
    branch: '',
    head: '',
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
    lastActivityAt: 0
  }
}

function unsavedFile(worktree: Worktree, name: string): OpenFile {
  return {
    id: `${worktree.id}::${name}`,
    filePath: `${worktree.path}/${name}`,
    relativePath: name,
    worktreeId: worktree.id,
    language: 'markdown',
    isDirty: true,
    mode: 'edit'
  }
}

const noChanges = { counts: new Map(), checkStates: new Map(), previews: new Map() }

// A folder workspace keeps its folder on disk, so the collapsed summary must still say unsaved
// editor text is lost: confirming discards it without a recovery notice.
describe('delete dialog unsaved-file summaries', () => {
  it('says unsaved files will be lost on the single-workspace line', () => {
    const worktree = makeWorktree('journal')
    render(
      <DeleteWorktreeChangesSummary
        worktree={worktree}
        dirtyChanges={noChanges}
        unsavedFiles={[unsavedFile(worktree, 'today.md'), unsavedFile(worktree, 'ideas.md')]}
        atRiskLocalFilesByIdentity={new Map()}
      />
    )
    expect(screen.getAllByText('2 unsaved files will be lost').length).toBeGreaterThan(0)
  })

  it('says unsaved files will be lost on the collapsed lineage summary and each row', () => {
    const parent = makeWorktree('journal')
    const child = makeWorktree('drafts')
    render(
      <DeleteWorktreeLineageReview
        parent={parent}
        descendants={[child]}
        directChildIdentities={new Set()}
        repoMap={new Map([[folderRepo.id, folderRepo]])}
        dirtyChanges={noChanges}
        atRiskLocalFilesByIdentity={new Map()}
        unsavedFiles={[unsavedFile(parent, 'today.md'), unsavedFile(child, 'draft.md')]}
        keepChildren={false}
      />
    )
    const toggle = screen.getAllByRole('button', { expanded: false })[0]
    expect(toggle.textContent).toContain('2 unsaved files will be lost')

    cleanup()
    const row: WorktreeReviewRow = {
      worktree: child,
      identity: child.id,
      isParent: false,
      isDirectChild: true,
      isFolder: true,
      kept: false,
      changeCount: undefined,
      checkState: undefined,
      preview: undefined,
      ignored: undefined,
      unsaved: [unsavedFile(child, 'draft.md')]
    }
    render(
      <ul>
        <DeleteWorktreeLineageRow
          row={row}
          isExpanded={false}
          keepChildren={false}
          onToggle={() => {}}
        />
      </ul>
    )
    expect(screen.getByRole('button').textContent).toContain('1 unsaved file will be lost')
  })
})
