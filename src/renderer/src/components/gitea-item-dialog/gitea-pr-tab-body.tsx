import { GiteaIssueComments } from '@/components/gitea-item-dialog/gitea-issue-comments'
import { GiteaPrChecks } from '@/components/gitea-item-dialog/gitea-pr-checks'
import { GiteaPrFileDiff } from '@/components/gitea-item-dialog/gitea-pr-file-diff'
import { GiteaItemDescription } from '@/components/gitea-item-dialog/gitea-item-description'
import { GiteaReadFailed } from '@/components/gitea-item-dialog/gitea-read-failed'
import type { GiteaPrListRead } from '@/components/gitea-item-dialog/use-gitea-pr-resources'
import { Button } from '@/components/ui/button'
import type {
  GiteaComment,
  GiteaPRCheck,
  GiteaPRFile,
  GiteaPRReviewComment
} from '../../../../shared/gitea/gitea-types'
import type { GiteaIssueScope } from '@/store/slices/gitea/gitea'
import { useTranslate } from '@/i18n/use-translate'

type GiteaPrTabBodyProps = {
  tab: 'conversation' | 'files' | 'checks'
  body?: string
  bodyEditable: boolean
  onSaveBody: (body: string) => Promise<boolean>
  comments: GiteaComment[]
  files: GiteaPRFile[]
  /** The PR's changed-file count, which can exceed the files Orca loads. */
  totalChangedFiles?: number
  checks: GiteaPRCheck[] | null
  scope: GiteaIssueScope
  baseSha: string
  headSha: string
  isDark: boolean
  sideBySide: boolean
  onToggleSideBySide: () => void
  reviewComments: GiteaPRReviewComment[]
  onAddReviewComment: (path: string, line: number, body: string) => Promise<boolean>
  failedReads: ReadonlySet<GiteaPrListRead>
  onRetryRead: (read: GiteaPrListRead) => void
}

export function GiteaPrTabBody({
  tab,
  body,
  bodyEditable,
  onSaveBody,
  comments,
  files,
  totalChangedFiles,
  checks,
  scope,
  baseSha,
  headSha,
  isDark,
  sideBySide,
  onToggleSideBySide,
  reviewComments,
  onAddReviewComment,
  failedReads,
  onRetryRead
}: GiteaPrTabBodyProps): React.JSX.Element {
  const t = useTranslate()
  if (tab === 'conversation') {
    return (
      <>
        <GiteaItemDescription body={body} editable={bodyEditable} onSave={onSaveBody} />
        <GiteaIssueComments
          comments={comments}
          onRetryFailedRead={
            failedReads.has('comments') ? () => onRetryRead('comments') : undefined
          }
        />
      </>
    )
  }
  if (tab === 'files') {
    return (
      <div className="flex flex-col gap-3 p-3">
        <div className="flex items-center justify-end gap-3">
          {files.length > 0 &&
          totalChangedFiles !== undefined &&
          totalChangedFiles > files.length ? (
            <p className="mr-auto text-xs text-muted-foreground">
              {t(
                'auto.components.gitea.pr.tab.body.truncatedFiles',
                'Showing {{shown}} of {{total}} changed files. Open the pull request in Gitea for the rest.',
                { shown: files.length, total: totalChangedFiles }
              )}
            </p>
          ) : null}
          <Button variant="outline" size="xs" onClick={onToggleSideBySide}>
            {sideBySide
              ? t('auto.components.gitea.pr.tab.body.413feaa83a', 'Inline')
              : t('auto.components.gitea.pr.tab.body.5372c28376', 'Side by side')}
          </Button>
        </div>
        {failedReads.has('reviewComments') ? (
          <GiteaReadFailed
            message={t('gitea.readFailed.reviewComments', "Couldn't load line comments.")}
            onRetry={() => onRetryRead('reviewComments')}
          />
        ) : null}
        {failedReads.has('files') ? (
          <GiteaReadFailed
            message={t('gitea.readFailed.files', "Couldn't load changed files.")}
            onRetry={() => onRetryRead('files')}
          />
        ) : files.length === 0 ? (
          <p className="px-1 py-6 text-sm text-muted-foreground">
            {t('auto.components.gitea.pr.tab.body.53ab0c5a49', 'No changed files.')}
          </p>
        ) : (
          files.map((file) => (
            <GiteaPrFileDiff
              key={file.path}
              file={file}
              scope={scope}
              baseSha={baseSha}
              headSha={headSha}
              isDark={isDark}
              sideBySide={sideBySide}
              reviewComments={reviewComments.filter((c) => c.path === file.path)}
              onAddReviewComment={onAddReviewComment}
            />
          ))
        )}
      </div>
    )
  }
  return <GiteaPrChecks checks={checks} scope={scope} headSha={headSha} />
}
