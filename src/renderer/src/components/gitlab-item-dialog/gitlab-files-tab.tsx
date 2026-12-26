import { useCommentField } from '@/components/diff-comments/use-comment-field'
import { inlineCommentLineNumber } from './inline-comment-line'
import { useFieldError } from '@/components/ui/field-error'
import { LoaderCircle, Send } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { TabsContent } from '@/components/ui/tabs'
import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import { loadAfterMonacoUiLocale } from '@/lib/editor/monaco/monaco-ui-locale'
import { useTranslate } from '@/i18n/use-translate'
import type { GitLabWorkItem } from '../../../../shared/gitlab/gitlab-types'
import type { GitLabItemDialogState } from './use-gitlab-item-dialog-state'
import type { GitLabReviewActions } from './use-gitlab-review-actions'

// Why: the viewer pulls in Monaco; a static import would make every GitLab Tasks open load it.
const GitLabMRDiffViewer = lazyWithPreload(
  () =>
    loadAfterMonacoUiLocale(() => import('./gitlab-mr-diff-viewer')).then((module) => ({
      default: module.GitLabMRDiffViewer
    })),
  { reloadKey: 'gitlab-item-dialog-files' }
)

type Props = {
  item: GitLabWorkItem
  state: GitLabItemDialogState
  reviewActions: GitLabReviewActions
}

export function GitLabFilesTab({ item, state, reviewActions }: Props) {
  const t = useTranslate()
  const {
    details,
    inlineCommentBody,
    inlineCommentFilePath,
    inlineCommentLine,
    inlineCommentSubmitting,
    loading,
    setInlineCommentBody,
    setInlineCommentFilePath,
    setInlineCommentLine
  } = state
  const field = useCommentField(inlineCommentBody)
  const lineLabel = t('auto.components.GitLabItemDialog.7a7204417f', 'Line')
  const inlineCommentLabel = t('auto.components.GitLabItemDialog.21f8dde18a', 'Inline comment')
  const line = inlineCommentLineNumber(inlineCommentLine)
  const lineField = useFieldError(
    Boolean(inlineCommentLine.trim()) &&
      line === null &&
      t('forms.positiveInteger', 'Enter a whole number greater than zero.'),
    'mt-1 text-right text-xs text-destructive'
  )
  const fileSelected = details?.files?.some((file) => file.path === inlineCommentFilePath)
  const fileField = useFieldError(
    Boolean(inlineCommentFilePath) &&
      !fileSelected &&
      t('auto.components.GitLabItemDialog.00d0d25825', 'File, line, and comment are required.')
  )
  if (item.type !== 'mr') {
    return null
  }
  return (
    <TabsContent value="files" className="mt-0 space-y-3">
      {loading && !details ? (
        <div className="flex items-center justify-center py-12">
          <LoaderCircle className="size-5 animate-spin text-muted-foreground" />
        </div>
      ) : details?.files?.length ? (
        <>
          <div className="rounded-md border border-border/50 bg-muted/20 p-3">
            <div className="grid grid-cols-[minmax(0,1fr)_80px] gap-2">
              <select
                {...fileField.props}
                value={inlineCommentFilePath}
                onChange={(event) => setInlineCommentFilePath(event.target.value)}
                aria-label={t('auto.components.GitLabItemDialog.ceb08a733d', 'File')}
                className="aria-invalid:border-destructive h-8 min-w-0 rounded-md border border-input bg-background px-2 text-xs text-foreground"
              >
                <option value="">{t('auto.components.GitLabItemDialog.ceb08a733d', 'File')}</option>
                {details.files.map((file) => (
                  <option key={file.path} value={file.path}>
                    {file.path}
                  </option>
                ))}
              </select>
              <input
                {...lineField.props}
                value={inlineCommentLine}
                onChange={(event) => setInlineCommentLine(event.target.value)}
                inputMode="numeric"
                aria-label={lineLabel}
                placeholder={lineLabel}
                className="aria-invalid:border-destructive h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground"
              />
            </div>
            {lineField.hint}
            {fileField.hint}
            <textarea
              {...field.props}
              value={inlineCommentBody}
              onChange={(event) => setInlineCommentBody(event.target.value)}
              rows={2}
              aria-label={inlineCommentLabel}
              placeholder={inlineCommentLabel}
              className="aria-invalid:ring-1 aria-invalid:ring-destructive aria-invalid:border-destructive mt-2 w-full resize-none rounded-md border border-input bg-background px-2.5 py-1.5 text-sm shadow-xs focus:border-ring focus:outline-none focus:ring-[3px] focus:ring-ring/50"
            />
            {field.hint}
            <div className="mt-2 flex justify-end">
              <Button
                type="button"
                size="sm"
                disabled={
                  inlineCommentSubmitting || !fileSelected || line === null || !field.canSubmit
                }
                onClick={() => void reviewActions.handleSubmitInlineComment()}
              >
                {inlineCommentSubmitting ? (
                  <LoaderCircle className="size-3.5 animate-spin" />
                ) : (
                  <Send className="size-3.5" />
                )}
                {t('auto.components.GitLabItemDialog.84012fa8fb', 'Comment')}
              </Button>
            </div>
          </div>
          <GitLabMRDiffViewer.WithFallback
            fallback={
              <div className="flex items-center justify-center py-6">
                <LoaderCircle className="size-4 animate-spin text-muted-foreground" />
              </div>
            }
            files={details.files}
            comments={details.comments}
            openInGitLabUrl={
              details.item.url ? `${details.item.url.replace(/\/$/, '')}/diffs` : undefined
            }
            onAddLineComment={reviewActions.handleAddInlineComment}
          />
        </>
      ) : details && details.files === undefined ? (
        <p className="text-sm text-muted-foreground">
          {t('auto.components.GitHubItemDialog.filesUnavailable', "Couldn't load changed files.")}
        </p>
      ) : (
        <p className="text-sm text-muted-foreground">
          {t('auto.components.GitLabItemDialog.808b1ca1ba', 'No changed files.')}
        </p>
      )}
    </TabsContent>
  )
}
