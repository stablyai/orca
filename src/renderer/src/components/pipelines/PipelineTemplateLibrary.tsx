import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { ArrowRight } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'

export type TemplateLibraryItem = {
  key: string
  title: string
  kind: 'drafts' | 'versions'
  version?: string | number
  disabledVersion?: boolean
  onOpen: () => void
  actions?: ReactNode
}

export function PipelineTemplateLibrary({
  items,
  busy
}: {
  items: TemplateLibraryItem[]
  busy: boolean
}) {
  const t = useTranslate()
  return (['drafts', 'versions'] as const).map((kind) => (
    <section key={kind} className="space-y-3">
      <h3 className="text-sm font-semibold">
        {kind === 'drafts'
          ? t('pipelines.drafts', 'Drafts')
          : t('pipelines.publishedTemplates', 'Published templates')}
      </h3>
      <PipelineTemplateRows items={items.filter((item) => item.kind === kind)} busy={busy} />
    </section>
  ))
}

function PipelineTemplateRows({ items, busy }: { items: TemplateLibraryItem[]; busy: boolean }) {
  const t = useTranslate()
  if (items.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        {t('pipelines.emptyLibrary', 'No matching templates.')}
      </p>
    )
  }
  return (
    <div className="space-y-2">
      {items.map((item) => (
        <div key={item.key} className="space-y-3 rounded-md border p-3">
          <div className="flex min-w-0 items-start gap-2">
            <Button
              variant="ghost"
              className="h-auto min-w-0 flex-1 justify-start text-left"
              disabled={busy}
              onClick={item.onOpen}
            >
              <span className="min-w-0 flex-1 whitespace-normal break-words">{item.title}</span>
              <span className="shrink-0 text-xs text-muted-foreground">
                {item.kind === 'drafts'
                  ? t('pipelines.edit', 'Edit')
                  : t('pipelines.viewTemplate', 'View')}
              </span>
              <ArrowRight className="size-4 shrink-0" />
            </Button>
            <Badge variant="secondary">
              {item.kind === 'drafts'
                ? t('pipelines.draft', 'Draft')
                : item.disabledVersion
                  ? t('pipelines.disabled', 'Disabled')
                  : item.version}
            </Badge>
          </div>
          {item.actions && (
            <div className="flex flex-wrap items-center gap-2 border-t pt-3">{item.actions}</div>
          )}
        </div>
      ))}
    </div>
  )
}
