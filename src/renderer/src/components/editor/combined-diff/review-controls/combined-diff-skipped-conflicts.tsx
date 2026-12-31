import type React from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { OpenFile } from '@/store/slices/editor/types/open-file'

type SkippedConflicts = NonNullable<OpenFile['skippedConflicts']>

export function CombinedDiffSkippedConflictsEmptyState({
  commitHeader,
  onReviewConflicts,
  skippedConflicts
}: {
  commitHeader: React.ReactNode
  onReviewConflicts: () => void
  skippedConflicts: SkippedConflicts
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex h-full min-h-0 flex-col">
      {commitHeader}
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center-safe gap-3 overflow-auto p-4 scrollbar-sleek">
        <div className="max-w-md shrink-0 space-y-1 text-center [overflow-wrap:anywhere]">
          <h2 className="text-sm font-medium text-foreground">
            {t(
              'auto.components.editor.CombinedDiffViewer.820ec01f24',
              'Conflicted files are reviewed separately'
            )}
          </h2>
          <p className="text-xs text-muted-foreground">
            {t(
              'auto.components.editor.CombinedDiffViewer.skippedConflictsExcluded',
              '{{count}} unresolved conflicts were excluded from this diff view.',
              {
                count: skippedConflicts.length,
                defaultValue_one: '{{count}} unresolved conflict was excluded from this diff view.'
              }
            )}
          </p>
        </div>
        <ul
          tabIndex={0}
          className="max-h-72 min-h-8 outline-none focus-visible:ring-2 focus-visible:ring-ring/50 w-full max-w-md overflow-y-auto rounded-md border border-border py-1 font-mono text-xs select-text scrollbar-sleek"
        >
          {skippedConflicts.map(({ path }) => (
            <li
              key={path}
              dir="ltr"
              className="px-3 py-1 whitespace-pre-wrap [overflow-wrap:anywhere]"
            >
              {path}
            </li>
          ))}
        </ul>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-auto min-h-8 max-w-full shrink-0 whitespace-normal"
          onClick={onReviewConflicts}
        >
          {t('auto.components.editor.CombinedDiffViewer.39f8007549', 'Review conflicts')}
        </Button>
      </div>
    </div>
  )
}

export function CombinedDiffNoChangesEmptyState({
  commitHeader
}: {
  commitHeader: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex h-full min-h-0 flex-col">
      {commitHeader}
      <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
        {t('auto.components.editor.CombinedDiffViewer.fd8892b120', 'No changes to display')}
      </div>
    </div>
  )
}

export function CombinedDiffSkippedConflictNotice({
  onReviewConflicts,
  skippedConflicts
}: {
  onReviewConflicts: () => void
  skippedConflicts: SkippedConflicts
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="mx-4 mt-3 rounded-md border border-border/60 bg-muted/20 px-3 py-2 text-xs">
      <div className="font-medium text-foreground">
        {t(
          'auto.components.editor.CombinedDiffViewer.820ec01f24',
          'Conflicted files are reviewed separately'
        )}
      </div>
      <div className="mt-1 text-muted-foreground">
        {t(
          'auto.components.editor.CombinedDiffViewer.skippedConflictsExcluded',
          '{{count}} unresolved conflicts were excluded from this diff view.',
          {
            count: skippedConflicts.length,
            defaultValue_one: '{{count}} unresolved conflict was excluded from this diff view.'
          }
        )}
      </div>
      <div className="mt-2 flex items-center gap-2">
        <Button
          type="button"
          size="xs"
          variant="outline"
          className="h-7"
          onClick={onReviewConflicts}
        >
          {t('auto.components.editor.CombinedDiffViewer.39f8007549', 'Review conflicts')}
        </Button>
      </div>
    </div>
  )
}
