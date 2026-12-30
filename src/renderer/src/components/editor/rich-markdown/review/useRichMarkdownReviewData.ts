import { pathSpellingMatcher } from '../../../../../../shared/git/status/git-path-decoration'
import { lazyWorktreeHostFoldsUnicodeSpellings } from '@/runtime/hosts/platform/worktree-host-folds-unicode-spellings'
import { useMemo } from 'react'
import { getRelativePathInsideRoot } from '@/lib/path'
import { normalizeRelativePath } from '../../../../../../shared/file-access/cross-platform-path'
import { isAbsolutePathLike } from '../../view-mode/editor-panel-file-mode'
import { isMarkdownComment } from '@/lib/source-control/review/comments/diff-comment-compat'
import {
  formatMarkdownReviewNotes,
  sortMarkdownReviewNotes,
  type MarkdownReviewNote
} from '@/lib/editor/markdown/review-notes/markdown-review-notes'
import type { NotesSendMenuScope } from '../../review-note-delivery/NotesSendMenu'
import type { DiffComment } from '../../../../../../shared/file-review/diff-comment-types'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'

type UseRichMarkdownReviewDataOptions = {
  allDiffComments: DiffComment[] | undefined
  filePath: string
  markdownAnnotationFilePath?: string
  markdownAnnotationsEnabled: boolean
  markdownReviewContent: string
  worktreeId: string
  worktreeRoot: string | null
}

export function useRichMarkdownReviewData({
  allDiffComments,
  filePath,
  markdownAnnotationFilePath,
  markdownAnnotationsEnabled,
  markdownReviewContent,
  worktreeId,
  worktreeRoot
}: UseRichMarkdownReviewDataOptions): {
  canAnnotateRichMarkdown: boolean
  markdownComments: DiffComment[]
  markdownReviewNotes: MarkdownReviewNote[]
  sourceRelativePath: string | null
  unsentMarkdownReviewScope: NotesSendMenuScope<MarkdownReviewNote>[]
} {
  const t = useTranslate()
  const languageRevision = useUiLanguageRevision()
  const sourceRelativePath = useMemo(() => {
    if (!markdownAnnotationFilePath) {
      return getRelativePathInsideRoot(filePath, worktreeRoot)
    }
    // Why: Code mode files an absolute-path tab's notes (chat scratch, outside the worktree) under
    // that path verbatim; normalizing it here would hide those notes from this surface.
    if (isAbsolutePathLike(markdownAnnotationFilePath)) {
      return markdownAnnotationFilePath
    }
    // Git paths use '/'; only a Windows file path's backslashes are separators.
    return normalizeRelativePath(markdownAnnotationFilePath, filePath)
  }, [filePath, markdownAnnotationFilePath, worktreeRoot])
  const canAnnotateRichMarkdown = Boolean(markdownAnnotationsEnabled && sourceRelativePath !== null)
  // Why: stored notes stay intact; disabled review tools just stop surfacing them.
  const markdownComments = useMemo(() => {
    if (!markdownAnnotationsEnabled || sourceRelativePath === null) {
      return []
    }
    const matchesPath = pathSpellingMatcher(
      sourceRelativePath,
      lazyWorktreeHostFoldsUnicodeSpellings(worktreeId)
    )
    return (allDiffComments ?? [])
      .filter((comment) => matchesPath(comment.filePath))
      .filter(isMarkdownComment)
  }, [allDiffComments, markdownAnnotationsEnabled, sourceRelativePath, worktreeId])
  const markdownReviewNotes = useMemo(
    () => sortMarkdownReviewNotes(markdownComments),
    [markdownComments]
  )
  const unsentMarkdownReviewScope = useMemo<NotesSendMenuScope<MarkdownReviewNote>[]>(() => {
    const unsentNotes = markdownReviewNotes.filter((note) => !note.sentAt)
    return [
      {
        id: 'all',
        label: t('auto.components.editor.useRichMarkdownReviewData.f9d2acd6b0', 'All unsent notes'),
        notes: unsentNotes,
        formatPrompt: (notes) => formatMarkdownReviewNotes(notes, markdownReviewContent)
      }
    ]
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- translate() reads the UI language implicitly.
  }, [markdownReviewContent, markdownReviewNotes, languageRevision, t])

  return {
    canAnnotateRichMarkdown,
    markdownComments,
    markdownReviewNotes,
    sourceRelativePath,
    unsentMarkdownReviewScope
  }
}
