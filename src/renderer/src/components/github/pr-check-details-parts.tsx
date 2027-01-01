import { LoaderCircle } from 'lucide-react'
import CommentMarkdown from '@/components/comment-markdown/CommentMarkdown'
import { cn } from '@/lib/class-names'
import type {
  PRCheckAnnotation,
  PRCheckJob,
  PRCheckRunDetails
} from '#shared/github/checks/check-types'

/** A plain function, so the loaded details take over the same elements. */
export function renderCheckDetailsLoading(label: string): React.JSX.Element {
  return (
    <div role="status" aria-live="polite" className="flex min-h-24 min-w-0 flex-col gap-2.5 py-2">
      <div className="flex items-center gap-2 text-[12px] text-muted-foreground">
        <LoaderCircle className="size-3.5 shrink-0 animate-spin" />
        {label}
      </div>
      <div aria-hidden="true" className="flex flex-col gap-2">
        <div className="h-3 w-2/5 animate-pulse rounded bg-muted/60" />
        <div className="h-3 w-4/5 animate-pulse rounded bg-muted/50" />
        <div className="h-3 w-3/5 animate-pulse rounded bg-muted/40" />
      </div>
    </div>
  )
}

/** What the check wrote about itself. */
export function CheckOutputCard({ details }: { details: PRCheckRunDetails }): React.JSX.Element {
  return (
    <div className="min-w-0 rounded-md border border-border/40 bg-background/70 px-2.5 py-2">
      {details.title && (
        <div className="mb-1 break-words text-[12px] font-medium text-foreground">
          {details.title}
        </div>
      )}
      {details.summary && (
        <CommentMarkdown
          content={details.summary}
          variant="document"
          className="min-w-0 max-w-full overflow-hidden break-words text-[12px] leading-relaxed [&_a]:break-all [&_code]:break-words [&_pre]:max-w-full"
        />
      )}
      {details.text && (
        <CommentMarkdown
          content={details.text}
          variant="document"
          className="mt-2 min-w-0 max-w-full overflow-hidden break-words text-[12px] leading-relaxed [&_a]:break-all [&_code]:break-words [&_pre]:max-w-full"
        />
      )}
    </div>
  )
}

export function CheckAnnotationRow({
  annotation,
  pathLabel,
  divided
}: {
  annotation: PRCheckAnnotation
  pathLabel: string
  divided: boolean
}): React.JSX.Element {
  return (
    <div className={cn('min-w-0 px-2.5 py-2 text-[12px]', divided && 'border-t border-border/30')}>
      <div className="flex min-w-0 items-center gap-2">
        <span className="min-w-0 truncate font-mono text-[11px] text-muted-foreground">
          {pathLabel}
          {annotation.startLine ? `:${annotation.startLine}` : ''}
        </span>
        {annotation.annotationLevel && (
          <span className="shrink-0 text-[11px] text-muted-foreground">
            {annotation.annotationLevel}
          </span>
        )}
      </div>
      {annotation.title && (
        <div className="mt-1 break-words text-[12px] font-medium text-foreground">
          {annotation.title}
        </div>
      )}
      <div className="mt-1 break-words text-[12px] text-foreground">{annotation.message}</div>
      {annotation.rawDetails && (
        <pre className="mt-1 whitespace-pre-wrap break-words rounded bg-muted/40 p-2 font-mono text-[11px] text-muted-foreground">
          {annotation.rawDetails}
        </pre>
      )}
    </div>
  )
}

export function CheckJobRow({
  job,
  statusLabel,
  divided
}: {
  job: PRCheckJob
  statusLabel: string
  divided: boolean
}): React.JSX.Element {
  return (
    <div className={cn('min-w-0 px-2.5 py-2', divided && 'border-t border-border/30')}>
      <div className="flex min-w-0 items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-foreground">
          {job.name}
        </span>
        <span className="shrink-0 text-[11px] text-muted-foreground">{statusLabel}</span>
      </div>
      {job.steps.length > 0 && (
        <div className="mt-1 grid gap-1">
          {job.steps.map((step) => (
            <div
              key={step.name}
              className="flex min-w-0 items-center gap-2 text-[11px] text-muted-foreground"
            >
              <span className="min-w-0 flex-1 truncate">{step.name}</span>
              <span className="shrink-0">{step.conclusion ?? step.status}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
