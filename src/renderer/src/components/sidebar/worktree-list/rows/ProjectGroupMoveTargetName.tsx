import type React from 'react'
import { HostRowIcon } from '@/components/host-picker/host-row-icon'
import { LinuxPenguinIcon } from '@/components/icons/LinuxPenguinIcon'
import { useWslHostDistro } from '@/components/wsl-host-mark/WslHostMark'
import {
  EXECUTION_HOST_LABEL_FIELDS,
  selectExecutionHostDisplayLabel
} from '@/runtime/hosts/display/execution-host-display-label'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'

export function ProjectGroupMoveTargetName({
  name,
  hostId
}: {
  name: string
  hostId: ExecutionHostId | undefined
}): React.JSX.Element {
  return (
    <>
      <span className="max-w-48 truncate">{name}</span>
      {hostId ? <ProjectGroupHostLabel hostId={hostId} /> : null}
    </>
  )
}

function ProjectGroupHostLabel({ hostId }: { hostId: ExecutionHostId }): React.JSX.Element {
  const label = useAppStoreFields(EXECUTION_HOST_LABEL_FIELDS, (state) =>
    selectExecutionHostDisplayLabel(state, hostId)
  )
  const isWslHost = useWslHostDistro(hostId) !== null
  return (
    <span className="ml-auto flex min-w-0 max-w-48 items-center gap-1 pl-2 text-xs text-muted-foreground">
      {isWslHost ? (
        <LinuxPenguinIcon className="size-3.5 shrink-0" />
      ) : (
        <HostRowIcon hostId={hostId} className="size-3.5 shrink-0" />
      )}
      <span className="truncate">{label}</span>
    </span>
  )
}
