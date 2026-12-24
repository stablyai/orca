import { useTranslate } from '@/i18n/use-translate'
import type { PRCheckAnnotation } from '../../../../../../shared/github/checks/check-types'

export function CheckRunAnnotationsSection({
  annotations
}: {
  annotations: readonly PRCheckAnnotation[]
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="min-w-0 border-t border-border/60 pt-2">
      <div className="mb-1.5 text-3xs font-semibold uppercase tracking-wide text-muted-foreground">
        {t('auto.components.right.sidebar.checks.panel.content.f2fe8a4e8f', 'Annotations')}
      </div>
      <div className="flex flex-col gap-2">
        {annotations.map((annotation, index) => (
          <div key={`${annotation.path ?? 'annotation'}-${index}`} className="min-w-0">
            <div className="flex min-w-0 items-center gap-2">
              <span className="min-w-0 truncate font-mono text-2xs text-muted-foreground">
                {annotation.path ??
                  t('auto.components.right.sidebar.checks.panel.content.cdbfda4dec', 'Annotation')}
                {annotation.startLine ? `:${annotation.startLine}` : ''}
              </span>
              {annotation.annotationLevel && (
                <span className="shrink-0 text-2xs text-muted-foreground">
                  {annotation.annotationLevel}
                </span>
              )}
            </div>
            {annotation.title && (
              <div className="mt-0.5 text-xs font-medium text-foreground">{annotation.title}</div>
            )}
            <div className="mt-0.5 break-words text-xs text-foreground">{annotation.message}</div>
            {annotation.rawDetails && (
              <pre className="mt-1 whitespace-pre-wrap rounded bg-muted/40 p-2 font-mono text-2xs text-muted-foreground">
                {annotation.rawDetails}
              </pre>
            )}
          </div>
        ))}
      </div>
      {annotations.length >= 20 && (
        <div className="mt-1.5 text-3xs text-muted-foreground">
          {t(
            'auto.components.right.sidebar.checks.panel.content.df137989b3',
            'Showing first 20 annotations'
          )}
        </div>
      )}
    </div>
  )
}
