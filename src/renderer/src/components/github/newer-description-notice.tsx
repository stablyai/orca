import type React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'
import { codeHostFailure } from '../../../../shared/source-control/code-host-failure-copy'

/** GitHub's text beside a draft that was refused because others changed the same lines. */
export function NewerDescriptionNotice({
  newerBody
}: {
  newerBody: string | null
}): React.JSX.Element | null {
  const t = useTranslate()
  if (newerBody === null) {
    return null
  }
  return (
    <div className="flex flex-col gap-2 border-b border-border/50 px-4 py-3 text-xs">
      <p role="alert" className="text-destructive">
        {codeHostErrorText(codeHostFailure('github.descriptionConflict'))}
      </p>
      <pre className="scrollbar-sleek max-h-48 overflow-auto rounded-md border border-border/50 bg-muted/20 px-3 py-2 font-mono whitespace-pre-wrap wrap-anywhere text-foreground select-text">
        {newerBody.trim() ||
          t('auto.components.GitHubItemDialog.9b9cb55994', 'No description provided.')}
      </pre>
    </div>
  )
}
