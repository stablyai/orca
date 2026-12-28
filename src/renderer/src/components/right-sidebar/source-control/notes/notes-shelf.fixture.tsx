import { useState } from 'react'
import type { DiffComment } from '#shared/file-review/diff-comment-types'
import type { GitStatusEntry } from '#shared/git/status/git-status-types'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { FixtureFileRows, FixtureFolderCard } from '../panel/source-control-header-fixture-layout'
import { SourceControlNotesShelf } from './notes-shelf'

const FILES: GitStatusEntry[] = Array.from({ length: 12 }, (_, index) => ({
  path: `src/settings/section-${index + 1}.tsx`,
  status: 'modified',
  area: 'unstaged'
}))

function notes(count: number): DiffComment[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `note-${index + 1}`,
    worktreeId: 'fixture-workspace',
    filePath: `src/settings/section-${Math.floor(index / 3) + 1}.tsx`,
    lineNumber: index + 1,
    body: `Note ${index + 1}: keep the saved value when the request fails, show the error next to the field, and let the person retry without typing it again.`,
    createdAt: index,
    side: 'modified'
  }))
}

function Shelf({ count }: { count: number }) {
  const [expanded, setExpanded] = useState(true)
  return (
    <SourceControlNotesShelf
      activeWorktreeId="fixture-workspace"
      diffCommentsForActive={notes(count)}
      diffCommentCount={count}
      diffCommentsExpanded={expanded}
      setDiffCommentsExpanded={setExpanded}
      diffCommentsCopied={false}
      handleCopyDiffComments={async () => {}}
      setPendingDiffCommentsClear={() => {}}
      deleteDiffComment={async () => {}}
      handleOpenComment={() => {}}
    />
  )
}

function Panel({ count }: { count: number }) {
  return (
    <div className="flex h-[700px] flex-col overflow-hidden border border-border bg-sidebar">
      <div className="shrink-0">
        <Shelf count={count} />
      </div>
      <div className="flex-1 overflow-auto scrollbar-sleek pt-1">
        <FixtureFileRows files={FILES} viewMode="list" />
      </div>
    </div>
  )
}

export const oneNote = defineFixture({ width: 382, render: () => <Panel count={1} /> })
export const manyNotes = defineFixture({ width: 382, render: () => <Panel count={15} /> })
export const manyNotesNarrow = defineFixture({ width: 252, render: () => <Panel count={15} /> })
export const manyNotesFolderCard = defineFixture({
  width: 382,
  render: () => (
    <div className="scrollbar-sleek flex h-[700px] flex-col gap-2.5 overflow-y-auto p-2">
      <FixtureFolderCard changes={FILES.length}>
        <Shelf count={15} />
        <FixtureFileRows files={FILES} viewMode="list" />
      </FixtureFolderCard>
    </div>
  )
})
