import { useState } from 'react'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import type { FleetHost } from '../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import {
  HOST_REMOVE_BUSY_CODE,
  isRemovableFleetHost
} from '../../../../shared/orchestration/fleet-dashboard/fleet-host-removal'
import { FleetDialogFrame } from './FleetDialogFrame'
import type { FleetActions } from './use-fleet-actions'

/** "Remove host…" for a host that is not live; none for one the joined-worker Remove covers. */
export function FleetHostRemoveMenuItem({
  host,
  actions
}: {
  host: FleetHost
  actions: FleetActions
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!isRemovableFleetHost(host)) {
    return null
  }
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuItem variant="destructive" onSelect={() => actions.askRemoveHost(host)}>
        {t('fleet.removeHost.menu', 'Remove host…')}
      </DropdownMenuItem>
    </>
  )
}

/** Removes a host that is gone; while it still runs workers, only "Stop N workers and remove" does. */
export function FleetHostRemoveDialog({
  host,
  actions
}: {
  host: FleetHost
  actions: FleetActions
}): React.JSX.Element {
  const t = useTranslate()
  const [busy, setBusy] = useState(false)
  const [force, setForce] = useState(host.load > 0)
  const [refusal, setRefusal] = useState<string | null>(null)
  const workers = host.load
  const forceLabel =
    workers === 0
      ? t('fleet.removeHost.forceUnknown', 'Stop its workers and remove')
      : t('fleet.removeHost.force', 'Stop {{count}} workers and remove', {
          count: workers,
          defaultValue_one: 'Stop {{count}} worker and remove'
        })
  return (
    <FleetDialogFrame
      title={t('fleet.removeHost.title', 'Remove {{name}}?', { name: host.name })}
      description={t(
        'fleet.removeHost.description',
        'Its history stays in Fleet history. It cannot come back unless you add it again.'
      )}
      confirmLabel={force ? forceLabel : t('fleet.removeHost.confirm', 'Remove host')}
      destructive
      busy={busy}
      onClose={actions.closeDialog}
      onConfirm={() => {
        setBusy(true)
        setRefusal(null)
        void actions.removeHost(host, force).then((outcome) => {
          if (outcome.ok) {
            actions.closeDialog()
            return
          }
          setBusy(false)
          setRefusal(outcome.reason)
          if (outcome.code === HOST_REMOVE_BUSY_CODE) {
            setForce(true)
          }
        })
      }}
    >
      {force && refusal === null ? (
        <p className="text-sm text-muted-foreground">
          {t('fleet.removeHost.busy', 'Workers still run there. Removing it stops them.')}
        </p>
      ) : null}
      {refusal ? (
        <p role="alert" className="text-sm text-destructive">
          {refusal}
        </p>
      ) : null}
    </FleetDialogFrame>
  )
}
