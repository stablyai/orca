import { AlertTriangle } from 'lucide-react'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import type { TaskFolderSourceControlRoute } from '@/runtime/source-control/git/runtime-task-folder-client'
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { useWslHostReadOutage } from '../../../wsl-host-stopped/use-stopped-wsl-host'
import { WslHostStoppedNotice } from '../../../wsl-host-stopped/WslHostStoppedNotice'
import type { TaskFolderStatusFailure } from './use-task-folder-status'

/** A failed read of the Task Folder's repositories: the host needs an update, or the host's reason. */
export function TaskFolderStatusError({
  route,
  failure
}: {
  route: TaskFolderSourceControlRoute
  failure: TaskFolderStatusFailure
}): React.JSX.Element {
  const t = useTranslate()
  const environmentId = route.target.kind === 'environment' ? route.target.environmentId : null
  const hostLabel = useAppStore((state) =>
    environmentId === null
      ? null
      : selectExecutionHostDisplayLabel(state, toRuntimeExecutionHostId(environmentId), { t })
  )
  // A stopped distro's read error is not the workspace's; show the notice single-repo shows.
  const outage = useWslHostReadOutage(route.worktreeId)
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
              ? t(
                  'sourceControl.multiRepo.updateHost',
                  "Update Orca on {{host}} to see this Task Folder's repositories here",
                  { host: hostLabel ?? t('gitGraph.thisHost', 'this host') }
                )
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
