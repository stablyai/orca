import { expect, it } from 'vitest'
import { applyDiffCommentWrite } from '../../../../../../shared/file-review/diff-comment-mutation'
import { DiffCommentSchema } from '../../../../../../shared/file-review/diff-comment-schema'
import type { DiffComment } from '../../../../../../shared/file-review/diff-comment-types'
import {
  formatDiffComment,
  formatDiffComments
} from '../../../../../../shared/file-review/diff-comments-format'
import { diffNoteOrigin } from './diff-note-origin'

it('keeps the reviewed commits on notes handed off together, even after an older client edits one', () => {
  const path = 'src/example.ts'
  const first = { commitOid: 'a'.repeat(40), parentOid: 'b'.repeat(40) }
  const root = { commitOid: 'e'.repeat(64), parentOid: null }
  const staged: DiffComment = {
    id: 'staged-note',
    worktreeId: 'demo-worktree',
    filePath: path,
    scope: 'staged',
    lineNumber: 42,
    body: 'Worktree check',
    createdAt: 1,
    side: 'modified'
  }
  const earlier = DiffCommentSchema.parse({
    ...staged,
    ...diffNoteOrigin({ diffSource: 'commit', commitCompare: first }, path, 'src/current.ts'),
    id: 'earlier-note',
    scope: undefined,
    body: 'Earlier revision'
  })
  const rootNote = DiffCommentSchema.parse({
    ...earlier,
    ...diffNoteOrigin({ diffSource: 'combined-commit', commitCompare: root }, path),
    id: 'root-note',
    body: 'Root revision'
  })
  const olderClientView = { ...earlier, reviewedCommit: undefined }
  const updated = applyDiffCommentWrite([earlier, rootNote, staged], {
    diffCommentsBase: [olderClientView, rootNote, staged],
    diffComments: [{ ...olderClientView, body: 'Edited earlier revision' }, rootNote, staged]
  })!
  const secondEarlierNote = { ...earlier, id: 'follow-up', body: 'Second note on earlier revision' }

  expect(
    applyDiffCommentWrite([earlier], {
      diffComments: [{ ...olderClientView, body: 'Edited by a client without a base snapshot' }]
    })
  ).toMatchObject([{ reviewedCommit: first }])

  expect(formatDiffComments([staged])).toBe(
    'File: src/example.ts\nLine: 42\nUser comment: "Worktree check"'
  )
  expect(formatDiffComments([updated[0]!, rootNote, staged, secondEarlierNote])).toBe(
    [
      'File: src/example.ts\nLine: 42\nUser comment: "Worktree check"',
      `Review notes on commit ${first.commitOid} (parent ${first.parentOid}):\nFile: src/example.ts\nLine: 42\nUser comment: "Edited earlier revision"`,
      'File: src/example.ts\nLine: 42\nUser comment: "Second note on earlier revision"',
      `Review notes on commit ${root.commitOid} (empty tree):\nFile: src/example.ts\nLine: 42\nUser comment: "Root revision"`
    ].join('\n\n')
  )
  expect(formatDiffComment(rootNote)).toBe(
    `Review notes on commit ${root.commitOid} (empty tree):\nFile: src/example.ts\nLine: 42\nUser comment: "Root revision"`
  )
  expect(
    diffNoteOrigin(
      { diffSource: 'branch', commitCompare: first },
      'src/inactive.ts',
      'src/current.ts'
    )
  ).toEqual({ filePath: 'src/current.ts', source: 'diff' })
  expect(
    diffNoteOrigin(
      { diffSource: 'commit', commitCompare: { commitOid: 'HEAD', parentOid: null } },
      path
    )
  ).toEqual({ filePath: path, source: 'diff' })
})
