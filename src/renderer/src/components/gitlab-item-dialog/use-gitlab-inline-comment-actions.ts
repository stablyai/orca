import { useCallback } from 'react'
import { toast } from 'sonner'
import { inlineCommentLineNumber } from './inline-comment-line'
import { gitLabApiFor } from '@/runtime/repository-gitlab/gitlab-owner-api'
import { getCommentBodySubmitState } from '@/lib/source-control/review/comments/comment-body-submit-state'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type { GitLabMRFile, GitLabWorkItem } from '../../../../shared/gitlab/gitlab-types'
import type { DiffSection } from '@/components/editor/diff/sections/diff-section-types'
import { getGitLabContextLineOldNumber } from '../../../../shared/gitlab/mr-inline-comment-position'
import { showGitLabMutationError } from './gitlab-item-dialog-parts'
import type { GitLabDialogRepoSelector } from './gitlab-item-dialog-types'
import type { GitLabItemDialogState } from './use-gitlab-item-dialog-state'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'

type InlineCommentState = Pick<
  GitLabItemDialogState,
  | 'claimDetailsOwner'
  | 'details'
  | 'inlineCommentBody'
  | 'inlineCommentFilePath'
  | 'inlineCommentLine'
  | 'mountedRef'
  | 'setDetails'
  | 'setInlineCommentBody'
  | 'setInlineCommentSubmitting'
>

export function useGitLabInlineCommentActions(
  item: GitLabWorkItem | null,
  repoSelector: GitLabDialogRepoSelector | null,
  state: InlineCommentState
) {
  const {
    claimDetailsOwner,
    details,
    inlineCommentBody,
    inlineCommentFilePath,
    inlineCommentLine,
    mountedRef,
    setDetails,
    setInlineCommentBody,
    setInlineCommentSubmitting
  } = state

  const submitInlineReviewComment = useCallback(
    async ({
      file,
      line,
      body
    }: {
      file: GitLabMRFile
      line: number
      body: string
    }): Promise<boolean> => {
      if (!repoSelector || !item || !details || item.type !== 'mr') {
        return false
      }
      const bodyState = getCommentBodySubmitState(body)
      if (bodyState.status !== 'ready') {
        return false
      }
      if (!details.baseSha || !details.startSha || !details.headSha) {
        toast.error(
          translate(
            'auto.components.GitLabItemDialog.ffdd9a78e1',
            'MR diff refs are unavailable for inline comments.'
          )
        )
        return false
      }
      const oldLine = getGitLabContextLineOldNumber(file.diff, line)
      const ownsResult = claimDetailsOwner()
      try {
        const result = await gitLabApiFor(repoSelector).addMRInlineComment({
          ...repoSelector,
          iid: item.number,
          projectRef: details.item.projectRef ?? item.projectRef ?? null,
          input: {
            body: bodyState.body,
            path: file.path,
            ...(file.oldPath ? { oldPath: file.oldPath } : {}),
            line,
            ...(oldLine !== undefined ? { oldLine } : {}),
            baseSha: details.baseSha,
            startSha: details.startSha,
            headSha: details.headSha
          }
        })
        if (!mountedRef.current) {
          return false
        }
        if (result.ok) {
          if (ownsResult()) {
            setDetails((current) =>
              current ? { ...current, comments: [...current.comments, result.comment] } : current
            )
          }
          useAppStore.getState().recordFeatureInteraction('gitlab-tasks')
          toast.success(
            translate('auto.components.GitLabItemDialog.60c13320c4', 'Inline comment added')
          )
          return true
        }
        toast.error(codeHostErrorText(result))
        return false
      } catch (error) {
        if (mountedRef.current) {
          showGitLabMutationError(error)
        }
        return false
      }
    },
    [claimDetailsOwner, details, item, mountedRef, repoSelector, setDetails]
  )

  const handleSubmitInlineComment = useCallback(async (): Promise<void> => {
    if (!repoSelector || !item || !details || item.type !== 'mr') {
      return
    }
    const file = (details.files ?? []).find((row) => row.path === inlineCommentFilePath)
    const line = inlineCommentLineNumber(inlineCommentLine)
    const bodyState = getCommentBodySubmitState(inlineCommentBody)
    if (!file || line === null || bodyState.status !== 'ready') {
      return
    }
    setInlineCommentSubmitting(true)
    const ownsResult = claimDetailsOwner()
    // The shared submitter reports its own failures and resolves; it never rejects.
    const submitted = await submitInlineReviewComment({ file, line, body: inlineCommentBody })
    if (ownsResult()) {
      setInlineCommentSubmitting(false)
    }
    // Text typed while this comment was sending stays.
    if (submitted && mountedRef.current && ownsResult()) {
      setInlineCommentBody((current) => (current === inlineCommentBody ? '' : current))
    }
  }, [
    claimDetailsOwner,
    details,
    inlineCommentBody,
    inlineCommentFilePath,
    inlineCommentLine,
    item,
    mountedRef,
    repoSelector,
    setInlineCommentBody,
    setInlineCommentSubmitting,
    submitInlineReviewComment
  ])

  const handleAddInlineComment = useCallback(
    async (
      section: DiffSection,
      { lineNumber, body }: { lineNumber: number; startLine?: number; body: string }
    ): Promise<boolean> => {
      const file = (details?.files ?? []).find((row) => row.path === section.path)
      if (!file) {
        return false
      }
      // GitLab's single-line position mapper has no range field; multi-line selections land on the end line.
      return submitInlineReviewComment({ file, line: lineNumber, body })
    },
    [details, submitInlineReviewComment]
  )

  return { handleAddInlineComment, handleSubmitInlineComment }
}
