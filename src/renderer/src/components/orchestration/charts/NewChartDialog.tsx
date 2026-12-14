import React, { useState } from 'react'
import { GitFork, GitMerge, Sparkles, Workflow } from 'lucide-react'
import type { ChartShape } from '../../../../../shared/orchestration/charts/chart-schema'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'

type NewChartDialogProps = {
  open: boolean
  defaultShape: ChartShape
  onOpenChange: (open: boolean) => void
  onCreateManual: (shape: ChartShape, name: string) => void
  onCreateWithAi: (shape: ChartShape, name: string) => void
}

export function NewChartDialog({
  open,
  defaultShape,
  onOpenChange,
  onCreateManual,
  onCreateWithAi
}: NewChartDialogProps): React.JSX.Element {
  const t = useTranslate()
  const [shape, setShape] = useState<ChartShape>(defaultShape)
  const [mode, setMode] = useState<'manual' | 'ai'>('manual')
  const [name, setName] = useState('')

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (mode === 'ai') {
      onCreateWithAi(shape, name)
    } else {
      onCreateManual(shape, name)
    }
    onOpenChange(false)
    setName('')
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="form">
        <DialogHeader>
          <DialogTitle>{t('orchestrationCharts.new.title', 'New orchestration chart')}</DialogTitle>
          <DialogDescription>
            {t(
              'orchestrationCharts.new.description',
              'Choose how your agents coordinate, then draft manually or describe it with AI.'
            )}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="new-chart-name">
              {t('orchestrationCharts.new.nameLabel', 'Chart name')}
            </Label>
            <Input
              id="new-chart-name"
              placeholder={
                shape === 'hierarchy'
                  ? t('orchestrationCharts.new.hierarchyPlaceholder', 'Feature Engineering Team')
                  : t('orchestrationCharts.new.pipelinePlaceholder', 'Build & Review Pipeline')
              }
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>

          <div className="space-y-1.5">
            <Label>{t('orchestrationCharts.new.shapeLabel', 'Coordination shape')}</Label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                aria-pressed={shape === 'hierarchy'}
                onClick={() => setShape('hierarchy')}
                className={cn(
                  'rounded-lg border p-3 text-left transition-colors',
                  shape === 'hierarchy'
                    ? 'border-foreground bg-accent'
                    : 'border-border bg-card hover:bg-accent/50'
                )}
              >
                <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                  <GitFork className="size-3.5" />
                  {t('orchestrationCharts.shape.hierarchy', 'Hierarchy')}
                </div>
                <p className="mt-1 text-2xs text-muted-foreground">
                  {t(
                    'orchestrationCharts.new.hierarchyHelp',
                    'Manager tree. Specialists report through managers.'
                  )}
                </p>
              </button>
              <button
                type="button"
                aria-pressed={shape === 'pipeline'}
                onClick={() => setShape('pipeline')}
                className={cn(
                  'rounded-lg border p-3 text-left transition-colors',
                  shape === 'pipeline'
                    ? 'border-foreground bg-accent'
                    : 'border-border bg-card hover:bg-accent/50'
                )}
              >
                <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                  <GitMerge className="size-3.5" />
                  {t('orchestrationCharts.shape.pipeline', 'Pipeline')}
                </div>
                <p className="mt-1 text-2xs text-muted-foreground">
                  {t(
                    'orchestrationCharts.new.pipelineHelp',
                    'Ordered stages with automatic handoffs and quality gates.'
                  )}
                </p>
              </button>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label>{t('orchestrationCharts.new.methodLabel', 'Starting point')}</Label>
            <div className="grid grid-cols-2 gap-2">
              <Button
                type="button"
                variant={mode === 'manual' ? 'secondary' : 'outline'}
                className="justify-start"
                aria-pressed={mode === 'manual'}
                onClick={() => setMode('manual')}
              >
                <Workflow className="size-4" />
                {t('orchestrationCharts.new.doItYourself', 'Do it yourself')}
              </Button>
              <Button
                type="button"
                variant={mode === 'ai' ? 'secondary' : 'outline'}
                className="justify-start"
                aria-pressed={mode === 'ai'}
                onClick={() => setMode('ai')}
              >
                <Sparkles className="size-4" />
                {t('orchestrationCharts.new.useAi', 'Use AI')}
              </Button>
            </div>
          </div>

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              {t('components.ui.dialog.cancel', 'Cancel')}
            </Button>
            <Button type="submit">
              {mode === 'ai'
                ? t('orchestrationCharts.new.continueAi', 'Continue with AI')
                : t('orchestrationCharts.new.create', 'Create chart')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
