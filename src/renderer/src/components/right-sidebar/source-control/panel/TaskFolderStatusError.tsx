import { AlertTriangle } from 'lucide-react'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import type { TaskFolderSourceControlRoute } from '@/runtime/source-control/git/runtime-task-folder-client'
import { useWslHostReadOutage } from '../../../wsl-host-stopped/use-stopped-wsl-host'
import { WslHostStoppedNotice } from '../../../wsl-host-stopped/WslHostStoppedNotice'
import type { TaskFolderStatusFailure } from './use-task-folder-status'

/** A failed read of the Task Folder's repositories: the host needs an update, or the host's reason. */
export function TaskFolderStatusError({
  route,
  failure,
  inline = false
}: {
  route: TaskFolderSourceControlRoute
  failure: TaskFolderStatusFailure
  /** A one-line hint above a view that still works, rather than a warning card. */
  inline?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const { hostId } = route
  const hostLabel = useAppStore((state) =>
    route.target.kind === 'environment' && hostId
      ? selectExecutionHostDisplayLabel(state, hostId, { t })
      : null
  )
  const updateMessage = t(
    'sourceControl.multiRepo.updateHost',
    "Update Quibo on {{host}} (and on the computer it's reached through) to see all of this Task Folder's repositories here",
    { host: hostLabel ?? t('gitGraph.thisHost', 'this host') }
  )
  // A stopped distro's read error is not the workspace's; show the notice single-repo shows.
  const outage = useWslHostReadOutage(route.worktreeId)
  if (inline) {
    return (
      <p className="px-3 pt-2 text-xs break-words text-muted-foreground">
        {failure.kind === 'outdated-host'
          ? updateMessage
          : t(
              'sourceControl.multiRepo.otherReposUnreadable',
              "This Task Folder's other repositories couldn't be read: {{reason}}",
              { reason: failure.reason }
            )}
      </p>
    )
  }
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
            {failure.kind === 'outdated-host'
              ? updateMessage
              : t(
                  'sourceControl.multiRepo.statusReadFailed',
                  "Couldn't read this Task Folder's repositories. Commit and push are off until a refresh succeeds."
                )}
          </span>
        </div>
        {failure.kind === 'failed' ? (
          <pre className="scrollbar-sleek max-h-24 overflow-auto font-mono text-xs break-words whitespace-pre-wrap text-muted-foreground">
            {failure.reason}
          </pre>
        ) : null}
      </div>
    </div>
  )
}
