import { RuntimeRepairDialog } from '@/components/runtime-access/RuntimeRepairDialog'
import { useRecoveryServerDetails } from '../../recovery/server-outage/remote-server-outage'

/** Panes reattach by themselves once the server accepts this computer again. */
export function PaneServerRepairDialog({
  environmentId,
  onClose,
  onRestoreTerminalFocus
}: {
  environmentId: string
  onClose: () => void
  onRestoreTerminalFocus: () => void
}): React.JSX.Element {
  const { serverName } = useRecoveryServerDetails(environmentId)
  return (
    <RuntimeRepairDialog
      open
      onOpenChange={(open) => !open && onClose()}
      environmentId={environmentId}
      name={serverName}
      onCloseAutoFocus={(event) => {
        event.preventDefault()
        onRestoreTerminalFocus()
      }}
    />
  )
}
