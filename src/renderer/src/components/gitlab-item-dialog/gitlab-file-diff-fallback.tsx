import { AlertCircle, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { diffLineClass } from '@/lib/diff-line-class'
import type { DiffSection } from '@/components/editor/diff/sections/diff-section-types'

/** The raw patch rows, shown when the viewer cannot read this file or the file is over the size limit. */
export function GitLabFileDiffRows({ diff }: { diff: string }): React.JSX.Element {
  return (
    <pre className="overflow-auto whitespace-pre-wrap break-words py-2 font-mono text-[11px] leading-4 scrollbar-sleek">
      {diff.split('\n').map((diffLine, index) => (
        <div key={index} className={cn('px-3', diffLineClass(diffLine))}>
          {diffLine || ' '}
        </div>
      ))}
    </pre>
  )
}

export function GitLabFileDiffFallback({
  section,
  diff,
  onRetry
}: {
  section: DiffSection
  diff: string | undefined
  /** Absent when the file was read but is over the size limit; then there is nothing to retry. */
  onRetry?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="border-b border-border">
      <div className="flex items-center justify-between gap-2 bg-muted/30 px-3 py-1.5">
        <span className="min-w-0 truncate font-mono text-xs text-foreground">{section.path}</span>
        <span className="shrink-0 text-[11px] text-muted-foreground">
          <span className="text-(--diff-added)">+{section.added ?? 0}</span>{' '}
          <span className="text-(--diff-removed)">-{section.removed ?? 0}</span>
        </span>
      </div>
      {onRetry ? (
        <div className="flex items-center justify-between gap-3 px-3 py-1.5 text-[11px] text-muted-foreground">
          <div className="flex min-w-0 items-center gap-2">
            <AlertCircle className="size-3.5 shrink-0 text-destructive" />
            <span className="truncate">{section.error}</span>
          </div>
          <Button type="button" variant="ghost" size="xs" onClick={onRetry}>
            <RefreshCw className="size-3" />
            {t('auto.components.editor.DiffSectionBody.cef4cf0ff5', 'Retry')}
          </Button>
        </div>
      ) : null}
      {diff ? (
        <GitLabFileDiffRows diff={diff} />
      ) : (
        <div className="px-3 py-3 text-xs text-muted-foreground">
          {t('auto.components.GitLabItemDialog.007423f585', 'Diff content unavailable.')}
        </div>
      )}
    </div>
  )
}
