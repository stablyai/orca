import { Button } from '@/components/ui/button'
import {
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { Progress } from '@/components/ui/progress'
import { useTranslate } from '@/i18n/use-translate'
import { cloneActivityLabel, type CloneTask } from './clone-activity'

export function CloneProgress({ task }: { task: CloneTask }): React.JSX.Element {
  const t = useTranslate()
  const { folderName, destination, hostLabel, progress, cancel, stage, error } = task
  const failed = stage === 'failed'
  const label = cloneActivityLabel(task, t)
  return (
    <>
      <DialogHeader>
        <DialogTitle className="[overflow-wrap:anywhere]">
          {failed
            ? label
            : folderName && stage === 'cloning'
              ? t(
                  'auto.components.sidebar.useAddRepoCloneFlow.cloningProject',
                  'Cloning {{name}}',
                  { name: folderName }
                )
              : folderName ||
                t('auto.components.sidebar.AddRepoSteps.c05f88a31f', 'Clone from URL')}
        </DialogTitle>
        <DialogDescription size="compact" className="[overflow-wrap:anywhere]">
          {failed && folderName && <>{folderName} · </>}
          {hostLabel && <>{hostLabel} · </>}
          {t('auto.components.sidebar.AddRepoSteps.cloneParentFolder', 'Parent folder')}{' '}
          <span className="font-mono">{destination}</span>
        </DialogDescription>
      </DialogHeader>
      {!failed && (
        <div className="space-y-2">
          <div className="flex items-center gap-2 text-xs text-muted-foreground" role="status">
            <LoadingSpinner className="size-3.5" />
            {label}
            {progress && <span className="ml-auto tabular-nums">{progress.percent}%</span>}
          </div>
          {progress && <Progress aria-label={label} value={progress.percent} className="h-1.5" />}
        </div>
      )}
      {error && (
        <p
          role="alert"
          className="scrollbar-sleek max-h-32 overflow-y-auto text-xs text-destructive [overflow-wrap:anywhere]"
        >
          {error}
        </p>
      )}
      {stage !== 'opening' && (
        <DialogFooter>
          {cancel && (
            <Button variant="ghost" onClick={cancel}>
              {t('common.cancel', 'Cancel')}
            </Button>
          )}
          <DialogClose asChild>
            <Button autoFocus variant={failed ? 'ghost' : 'default'}>
              {failed
                ? t('common.close', 'Close')
                : t('auto.components.ui.dialog.minimize', 'Minimize')}
            </Button>
          </DialogClose>
        </DialogFooter>
      )}
    </>
  )
}
