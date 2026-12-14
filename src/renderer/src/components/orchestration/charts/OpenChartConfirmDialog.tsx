import React from 'react'
import type { OrchestrationChartBlueprint } from '../../../../../shared/orchestration/charts/chart-schema'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'

type OpenChartConfirmDialogProps = {
  targetChart: OrchestrationChartBlueprint | null
  currentName: string
  onCancel: () => void
  onSaveAndLoad: () => void
  onDiscardAndLoad: () => void
}

export function OpenChartConfirmDialog({
  targetChart,
  currentName,
  onCancel,
  onSaveAndLoad,
  onDiscardAndLoad
}: OpenChartConfirmDialogProps): React.JSX.Element {
  const t = useTranslate()

  return (
    <Dialog open={Boolean(targetChart)} onOpenChange={(open) => !open && onCancel()}>
      <DialogContent size="confirm">
        <DialogHeader>
          <DialogTitle>
            {t('orchestrationCharts.openConfirm.title', 'Unsaved chart edits')}
          </DialogTitle>
          <DialogDescription>
            {t(
              'orchestrationCharts.openConfirm.description',
              '"{{current}}" has unsaved changes. Save them before opening "{{target}}"?',
              { current: currentName, target: targetChart?.name ?? '' }
            )}
          </DialogDescription>
        </DialogHeader>

        {targetChart ? (
          <div className="rounded-md border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
            {t(
              'orchestrationCharts.openConfirm.preview',
              '{{name}} · {{shape}} · {{count}} seats',
              {
                name: targetChart.name,
                shape: targetChart.shape,
                count: targetChart.seats.length
              }
            )}
          </div>
        ) : null}

        <DialogFooter
          start={
            <Button type="button" variant="ghost" onClick={onCancel}>
              {t('components.ui.dialog.cancel', 'Cancel')}
            </Button>
          }
        >
          <Button type="button" variant="outline" onClick={onDiscardAndLoad}>
            {t('orchestrationCharts.openConfirm.discard', 'Discard and load')}
          </Button>
          <Button type="button" onClick={onSaveAndLoad}>
            {t('orchestrationCharts.openConfirm.saveFirst', 'Save edits first')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
