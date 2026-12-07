import type { AiMemoryMaintenanceAction } from '../../../../shared/ai-memory/ai-memory-types'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'

type AiMemoryMaintenanceDialogsProps = {
  compactConfirmOpen: boolean
  onCompactConfirmOpenChange: (open: boolean) => void
  onConfirmCompact: () => void
  report: { action: AiMemoryMaintenanceAction; output: string } | null
  reportTitle: string
  onCloseReport: () => void
}

export function AiMemoryMaintenanceDialogs({
  compactConfirmOpen,
  onCompactConfirmOpenChange,
  onConfirmCompact,
  report,
  reportTitle,
  onCloseReport
}: AiMemoryMaintenanceDialogsProps): React.JSX.Element {
  const t = useTranslate()

  return (
    <>
      <Dialog open={compactConfirmOpen} onOpenChange={onCompactConfirmOpenChange}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {t('aiMemory.maintenance.compactConfirmTitle', 'Compact AI Memory database?')}
            </DialogTitle>
            <DialogDescription>
              {t(
                'aiMemory.maintenance.compactConfirmDescription',
                'Compaction runs VACUUM and removes old historical data across the AI Memory database. Continue?'
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onCompactConfirmOpenChange(false)}>
              {t('common.cancel', 'Cancel')}
            </Button>
            <Button
              type="button"
              onClick={() => {
                onCompactConfirmOpenChange(false)
                onConfirmCompact()
              }}
            >
              {t('aiMemory.maintenance.compact', 'Compact database')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(report)}
        onOpenChange={(open) => {
          if (!open) {
            onCloseReport()
          }
        }}
      >
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{reportTitle}</DialogTitle>
          </DialogHeader>
          <pre className="scrollbar-sleek max-h-96 overflow-auto rounded-md border border-border bg-muted/40 p-3 font-mono text-xs whitespace-pre-wrap text-foreground">
            {report?.output}
          </pre>
          <DialogFooter>
            <Button type="button" onClick={onCloseReport}>
              {t('common.close', 'Close')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
