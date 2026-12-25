import { RuntimeRepairDialog } from '../../../../runtime-access/RuntimeRepairDialog'
import { useRecoveryServerDetails } from '../../recovery/server-outage/remote-server-outage'

/** Panes reattach by themselves once the server accepts this computer again. */
export function PaneServerRepairDialog({
  environmentId,
  onClose
}: {
  environmentId: string
  onClose: () => void
}): React.JSX.Element {
  const { serverName } = useRecoveryServerDetails(environmentId)
  return (
    <RuntimeRepairDialog
      open
      onOpenChange={(open) => !open && onClose()}
      environmentId={environmentId}
      name={serverName}
    />
  )
}
