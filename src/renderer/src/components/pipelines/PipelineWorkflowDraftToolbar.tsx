import { Code2, GitFork, List, Redo2, Undo2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

const draftViews = [
  ['canvas', GitFork],
  ['form', List],
  ['json', Code2]
] as const
export type DraftView = (typeof draftViews)[number][0]

export function PipelineWorkflowDraftToolbar({
  draftId,
  revision,
  clean,
  busy,
  canUndo,
  canRedo,
  view,
  onView,
  onTravel
}: {
  draftId: string
  revision?: number
  clean: boolean
  busy: boolean
  canUndo: boolean
  canRedo: boolean
  view: DraftView
  onView: (view: DraftView) => void
  onTravel: (direction: 'undo' | 'redo') => void
}) {
  const t = useTranslate()
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 space-y-1">
          {draftId && <p className="break-all font-mono text-sm font-semibold">{draftId}</p>}
          {typeof revision === 'number' && (
            <p className="text-xs text-muted-foreground">
              {t('pipelines.canvas.draftRevision', 'Draft revision {{revision}}', {
                revision
              })}{' '}
              ·{' '}
              {clean
                ? t('pipelines.canvas.saved', 'Saved')
                : t('pipelines.canvas.unsaved', 'Unsaved edits')}
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-1">
          <Button
            variant="outline"
            size="sm"
            disabled={busy || !canUndo}
            onClick={() => onTravel('undo')}
          >
            <Undo2 /> {t('pipelines.canvas.undo', 'Undo')}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={busy || !canRedo}
            onClick={() => onTravel('redo')}
          >
            <Redo2 /> {t('pipelines.canvas.redo', 'Redo')}
          </Button>
        </div>
      </div>
      <nav
        className="flex flex-wrap gap-1 border-b pb-2"
        aria-label={t('pipelines.canvas.views', 'Draft views')}
      >
        {draftViews.map(([value, Icon]) => (
          <Button
            key={value}
            size="sm"
            variant={view === value ? 'secondary' : 'ghost'}
            aria-pressed={view === value}
            onClick={() => onView(value)}
          >
            <Icon />
            {value === 'canvas'
              ? t('pipelines.canvas.tab', 'Canvas')
              : value === 'form'
                ? t('pipelines.canvas.form', 'Form')
                : t('pipelines.canvas.json', 'Portable JSON')}
          </Button>
        ))}
      </nav>
    </>
  )
}
export function PipelineWorkflowSurfaceTabs({
  surface,
  onEdit,
  onRun
}: {
  surface: 'draft' | 'execution'
  onEdit: () => void
  onRun: () => void
}) {
  const t = useTranslate()
  return (
    <nav
      aria-label={t('pipelines.canvas.workflowViews', 'Workflow views')}
      className="flex flex-wrap gap-1 border-b pb-2"
    >
      <Button
        size="sm"
        variant={surface === 'draft' ? 'secondary' : 'ghost'}
        aria-pressed={surface === 'draft'}
        onClick={onEdit}
      >
        {t('pipelines.canvas.editDraftView', 'Edit draft')}
      </Button>
      <Button
        size="sm"
        variant={surface === 'execution' ? 'secondary' : 'ghost'}
        aria-pressed={surface === 'execution'}
        onClick={onRun}
      >
        {t('pipelines.canvas.execution', 'Execution')}
      </Button>
    </nav>
  )
}
