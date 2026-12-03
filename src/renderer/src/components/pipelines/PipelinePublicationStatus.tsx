import { useEffect, useRef, type ReactNode } from 'react'
import { ArrowDownRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { canvasItemKey } from './workflow-canvas-document'
import {
  diagnosticField,
  noPipelineDiagnostics,
  type PipelineDiagnostic
} from './pipeline-publication-diagnostics'

export function PipelinePublicationStatus({
  hint,
  issues = noPipelineDiagnostics,
  availability = noPipelineDiagnostics,
  error,
  onSelect,
  children
}: {
  hint: string
  issues?: readonly PipelineDiagnostic[]
  availability?: readonly PipelineDiagnostic[]
  error?: string
  onSelect: (issue: PipelineDiagnostic) => void
  children: ReactNode
}) {
  const t = useTranslate()
  return (
    <section
      aria-label={t('pipelines.publishStatus.label', 'Publication')}
      className="space-y-2 rounded-md border bg-card p-3 text-card-foreground"
    >
      <p role="status" className="text-sm">
        {hint}
      </p>
      <DiagnosticList issues={issues} onSelect={onSelect} />
      {error && (
        <p role="alert" className="break-words text-sm text-destructive">
          {error}
        </p>
      )}
      <DiagnosticList issues={availability} onSelect={onSelect} advisory />
      <div className="flex flex-wrap gap-2">{children}</div>
    </section>
  )
}

function DiagnosticList({
  issues,
  onSelect,
  advisory
}: {
  issues: readonly PipelineDiagnostic[]
  onSelect: (issue: PipelineDiagnostic) => void
  advisory?: boolean
}) {
  if (!issues.length) {
    return null
  }
  const keys = new Map<string, number>()
  return (
    <ul
      className={`max-h-48 space-y-1 overflow-auto scrollbar-sleek ${advisory ? 'text-muted-foreground' : 'text-destructive'}`}
    >
      {issues.map((issue) => (
        <li
          key={canvasItemKey(keys, `${issue.message}/${issue.path?.join('.') ?? ''}`)}
          className="break-words text-xs"
        >
          {issue.selection || issue.json ? (
            <Button
              variant={advisory ? 'link-muted' : 'destructive-link'}
              size="inlineText"
              className="max-w-full justify-start text-left whitespace-normal"
              onClick={() => onSelect(issue)}
            >
              <ArrowDownRight aria-hidden="true" />
              <span className="min-w-0">
                {issue.message}
                {issue.path?.length ? (
                  <span className="ml-1 font-mono">({issue.path.join('.')})</span>
                ) : null}
              </span>
            </Button>
          ) : (
            <>
              {issue.message}
              {issue.path?.length ? (
                <span className="ml-1 font-mono">({issue.path.join('.')})</span>
              ) : null}
            </>
          )}
        </li>
      ))}
    </ul>
  )
}

export function PipelineDiagnosticDetails({
  issue,
  onEditJson
}: {
  issue: PipelineDiagnostic
  onEditJson?: () => void
}) {
  const t = useTranslate()
  const details = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const field = diagnosticField(issue)
    const target = Array.from(
      details.current?.closest('aside')?.querySelectorAll<HTMLElement>('[data-pipeline-field]') ??
        []
    ).find(
      ({ dataset }) =>
        dataset.pipelineField &&
        (field === dataset.pipelineField || field.startsWith(`${dataset.pipelineField}.`))
    )
    const focusable = target?.querySelector<HTMLElement>('[aria-invalid="true"]:not(:disabled)')
    const focus = focusable ?? target ?? details.current
    focus?.focus({ preventScroll: true })
    focus?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [issue])
  return (
    <div
      ref={details}
      tabIndex={-1}
      className="space-y-1 rounded-md border bg-muted/40 p-2 text-xs outline-ring"
    >
      <p className="break-words">{issue.message}</p>
      {issue.path?.length ? (
        <p className="break-all font-mono text-muted-foreground">{issue.path.join('.')}</p>
      ) : null}
      {onEditJson && (
        <Button variant="link" size="inlineText" onClick={onEditJson}>
          {t('pipelines.publishStatus.openJson', 'Open Portable JSON')}
        </Button>
      )}
    </div>
  )
}
