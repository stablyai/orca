import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { WorkspaceResource } from '@/lib/workspace/ownership/workspace-copy-owner'
import { parseReviewedCommit } from '../../../../../../shared/file-review/diff-comment-schema'
import type { DiffComment } from '../../../../../../shared/file-review/diff-comment-types'

type DiffNoteSource = WorkspaceResource & {
  diffSource?: OpenFile['diffSource']
  commitCompare?: Pick<NonNullable<OpenFile['commitCompare']>, 'commitOid' | 'parentOid'>
}

export function diffNoteOrigin(
  tab: DiffNoteSource,
  renderedPath: string,
  currentPath = renderedPath
): Pick<DiffComment, 'filePath' | 'source' | 'reviewedCommit'> {
  const reviewedCommit =
    tab.diffSource === 'commit' || tab.diffSource === 'combined-commit'
      ? parseReviewedCommit(tab.commitCompare)
      : undefined
  return reviewedCommit
    ? { filePath: renderedPath, source: 'diff', reviewedCommit }
    : { filePath: currentPath, source: 'diff' }
}
