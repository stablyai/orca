import { memo } from 'react'
import { AlertCircle, ArrowUpRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTrigger } from '@/components/ui/dialog'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { Progress } from '@/components/ui/progress'
import { useTranslate } from '@/i18n/use-translate'
import { CloneProgress } from './CloneProgress'
import {
  cloneActivityLabel,
  removeMinimizedClone,
  useMinimizedClones,
  type CloneTask
} from './clone-activity'

const MinimizedCloneRow = memo(function MinimizedCloneRow({
  id,
  task
}: {
  id: string
  task: CloneTask
}) {
  const t = useTranslate()
  const failed = task.stage === 'failed'
  const label = cloneActivityLabel(task, t)
  const { folderName, hostLabel, progress } = task

  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open && failed) {
          removeMinimizedClone(id)
        }
      }}
    >
      <DialogTrigger asChild>
        <Button
          variant="ghost-inset"
          size="menu"
          className="flex h-auto w-full items-start text-left"
        >
          {failed ? (
            <AlertCircle className="mt-0.5 size-3.5 text-destructive" />
          ) : (
            <LoadingSpinner className="mt-0.5 size-3.5" />
          )}
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2 text-[13px] leading-4">
              <span className="truncate">{folderName || task.destination}</span>
              {hostLabel && (
                <span className="truncate text-2xs font-normal text-muted-foreground">
                  {hostLabel}
                </span>
              )}
            </span>
            <span className="mt-0.5 flex items-center gap-1">
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2 text-2xs font-normal text-muted-foreground">
                  <span className={failed ? 'truncate text-destructive' : 'truncate'}>{label}</span>
                  {progress && <span className="ml-auto tabular-nums">{progress.percent}%</span>}
                </span>
                {progress && <Progress aria-hidden value={progress.percent} className="mt-1 h-1" />}
              </span>
              <ArrowUpRight
                aria-hidden
                className={progress ? 'self-end translate-y-1.5' : undefined}
              />
            </span>
          </span>
        </Button>
      </DialogTrigger>
      <DialogContent showCloseButton={false} scrollable>
        <CloneProgress task={task} />
      </DialogContent>
    </Dialog>
  )
})

export function MinimizedClones(): React.JSX.Element | null {
  const tasks = useMinimizedClones()
  const entries = Object.entries(tasks)
  if (entries.length === 0) {
    return null
  }
  return (
    <div className="worktree-sidebar-scrollbar max-h-1/2 shrink-0 overflow-y-auto overflow-x-hidden pl-1">
      {entries.map(([id, task]) => (
        <MinimizedCloneRow key={id} id={id} task={task} />
      ))}
    </div>
  )
}
