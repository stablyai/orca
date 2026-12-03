import { Plus, Sparkles } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { WorkflowDraftSourceKind } from './PipelineWorkflowDraftSource'

export function PipelineTemplateStarters({
  disabled,
  onWorkflow
}: {
  disabled: boolean
  onWorkflow: (source: WorkflowDraftSourceKind) => void
}) {
  const t = useTranslate()
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">{t('pipelines.createTemplate', 'Create template')}</h2>
      <div
        role="group"
        aria-label={t('pipelines.canvas.startingPoint', 'Starting point')}
        className="flex flex-wrap gap-2"
      >
        <Button disabled={disabled} onClick={() => onWorkflow('manual')}>
          <Plus /> {t('pipelines.canvas.emptyStarter', 'Empty canvas')}
        </Button>
        <Button variant="secondary" disabled={disabled} onClick={() => onWorkflow('ai')}>
          <Sparkles /> {t('pipelines.ai.create', 'Create with AI')}
        </Button>
      </div>
    </section>
  )
}
