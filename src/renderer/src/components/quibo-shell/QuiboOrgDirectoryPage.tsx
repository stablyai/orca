import type React from 'react'
import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import { useTranslate } from '@/i18n/use-translate'
import type { QuiboOrgDirectory } from '../../../../shared/quibo/control-room-types'
import type { QuiboPipelineComputer } from './quibo-pipeline-computers'
import { formatComputerName } from './QuiboTopBar'

type ReadyDirectory = Extract<QuiboOrgDirectory, { status: 'ready' }>

/** A page of what the engine lists, or why that list is not here. */
export function QuiboOrgDirectoryPage<Part extends 'members' | 'workflows'>({
  entry,
  directory,
  part,
  children
}: {
  entry: QuiboPipelineComputer
  directory: QuiboOrgDirectory | null
  part: Part
  children: (list: NonNullable<ReadyDirectory[Part]>) => React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const list = directory?.status === 'ready' ? directory[part] : null
  if (list) {
    return <>{children(list)}</>
  }
  if (!directory && entry.state !== 'offline') {
    return <DelayedLoadingStatus label={t('quibo.shell.engine.checking', 'Checking…')} />
  }
  const problem = directory?.status === 'unavailable' ? directory.error : entry.error
  return (
    <div role="status" className="space-y-1 text-settings-detail text-muted-foreground">
      <p>
        {directory?.status === 'needs-update'
          ? t(
              'quibo.shell.orgPages.needsUpdate',
              'Quibo on {{computer}} is too old to list members and workflows. Update it to see them.',
              { computer: formatComputerName(entry.name) }
            )
          : directory?.status !== 'ready'
            ? t('quibo.shell.orgPages.directoryUnread', 'Could not read this from the engine.')
            : part === 'members'
              ? t(
                  'quibo.shell.orgPages.membersNotShared',
                  'The engine did not share its members. It may be too old, or your role may not see them.'
                )
              : t(
                  'quibo.shell.orgPages.workflowsNotShared',
                  'The engine did not share its workflows. It may be too old, or your role may not see them.'
                )}
      </p>
      {problem ? <p className="text-xs wrap-anywhere">{problem}</p> : null}
    </div>
  )
}
