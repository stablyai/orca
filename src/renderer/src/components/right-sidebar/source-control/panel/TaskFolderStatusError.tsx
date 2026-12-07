import { AlertTriangle } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { useWslHostReadOutage } from '../../../wsl-host-stopped/use-stopped-wsl-host'
import { WslHostStoppedNotice } from '../../../wsl-host-stopped/WslHostStoppedNotice'

/** A failed read of the Task Folder's repositories, with the host's reason. */
export function TaskFolderStatusError({
  worktreeId,
  reason
}: {
  worktreeId: string
  reason: string
}): React.JSX.Element {
  const t = useTranslate()
  // A stopped distro's read error is not the workspace's; show the notice single-repo shows.
  const outage = useWslHostReadOutage(worktreeId)
  if (outage) {
    return (
      <WslHostStoppedNotice
        environmentId={outage.environmentId}
        distro={outage.distro}
        connecting={outage.connecting}
        className="py-6 text-xs"
      />
    )
  }
  return (
    <div className="px-3 pt-2">
      <div className="flex flex-col gap-1 rounded-md border border-status-warning-border bg-status-warning-background px-3 py-2">
        <div className="flex items-start gap-2">
          <AlertTriangle className="mt-px size-4 shrink-0 text-status-warning" />
          <span className="min-w-0 flex-1 text-xs text-foreground">
            {t(
              'sourceControl.multiRepo.statusReadFailed',
              "Couldn't read this Task Folder's repositories. Commit and push are off until a refresh succeeds."
            )}
          </span>
        </div>
        <pre className="scrollbar-sleek max-h-24 overflow-auto font-mono text-xs break-words whitespace-pre-wrap text-muted-foreground">
          {reason}
        </pre>
      </div>
    </div>
  )
}
