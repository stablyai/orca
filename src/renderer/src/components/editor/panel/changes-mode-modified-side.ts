import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { GitDiffTextResult } from '../../../../../shared/git/diff/git-diff-compare-types'

export function getChangesModeModifiedSide({
  diff,
  lastKnownDiskSignature,
  workingTreeContent,
  hasEditBuffer
}: {
  diff: GitDiffTextResult
  lastKnownDiskSignature: OpenFile['lastKnownDiskSignature']
  workingTreeContent: string
  hasEditBuffer: boolean
}): { content: string; editable: boolean } {
  // The tab's text belongs to the link's target, so saving from a diff of the link would overwrite that file.
  if (diff.modifiedIsSymlink) {
    return { content: diff.modifiedContent, editable: false }
  }
  const isCurrentDecodedFile =
    !diff.modifiedFromCommit &&
    diff.modifiedUtf8DiskSignature !== undefined &&
    diff.modifiedUtf8DiskSignature === lastKnownDiskSignature
  return {
    content: !hasEditBuffer && isCurrentDecodedFile ? diff.modifiedContent : workingTreeContent,
    editable: true
  }
}
