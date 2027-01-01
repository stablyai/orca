import CommentMarkdown from '@/components/comment-markdown/CommentMarkdown'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import type { PRCheckRunDetails } from '#shared/github/checks/check-types'
import { useTranslate } from '@/i18n/use-translate'
import { formatCheckRunOutputForClipboard } from '../actions/check-run-clipboard-text'

export function CheckRunOutput({ details }: { details: PRCheckRunDetails }): React.JSX.Element {
  const t = useTranslate()
  return (
    <section className="rounded-md border border-border bg-background">
      <div className="flex items-center justify-between border-b border-border px-3 py-2">
        <div className="text-sm font-medium">
          {t('auto.components.editor.CheckRunDetailsPanel.d098e5529a', 'Output')}
        </div>
        <CopyTextButton
          text={formatCheckRunOutputForClipboard(details)}
          label={t('auto.components.editor.CheckRunDetailsPanel.copyOutput', 'Copy output')}
        />
      </div>
      <div className="px-3 py-3">
        {details.title && (
          <div className="mb-2 text-sm font-medium text-foreground">{details.title}</div>
        )}
        {details.summary && (
          <CommentMarkdown
            content={details.summary}
            variant="document"
            className="min-w-0 max-w-full overflow-hidden break-words text-sm leading-relaxed [&_a]:break-all [&_code]:break-words [&_pre]:max-w-full"
          />
        )}
        {details.text && (
          <CommentMarkdown
            content={details.text}
            variant="document"
            className="mt-3 min-w-0 max-w-full overflow-hidden break-words text-sm leading-relaxed [&_a]:break-all [&_code]:break-words [&_pre]:max-w-full"
          />
        )}
      </div>
    </section>
  )
}
