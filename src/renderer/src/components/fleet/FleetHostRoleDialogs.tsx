import { useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { FleetHost } from '../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import { FleetDialogFrame } from './FleetDialogFrame'
import type { FleetActions } from './use-fleet-actions'

/** Turns a remote host into a fleet worker as well: placement may then start workers there. */
export function FleetUseAsWorkerDialog({
  host,
  actions
}: {
  host: FleetHost
  actions: FleetActions
}): React.JSX.Element {
  const t = useTranslate()
  const [busy, setBusy] = useState(false)
  return (
    <FleetDialogFrame
      title={t('fleet.role.useTitle', 'Use {{name}} as a fleet worker?', { name: host.name })}
      description={t(
        'fleet.role.useDescription',
        'It stays a remote host you can open. The coordinator may also start workers there when they fit. A re-pair under another key ends this.'
      )}
      confirmLabel={t('fleet.role.useConfirm', 'Use as fleet worker')}
      busy={busy}
      onClose={actions.closeDialog}
      onConfirm={() => {
        setBusy(true)
        void actions
          .run('orchestration.fleetHostUseAsWorker', { host: host.environmentId })
          .then(() => actions.closeDialog())
      }}
    />
  )
}

/** The host stops being a fleet worker; it drains first and stays a remote host. */
export function FleetStopWorkerDialog({
  host,
  actions
}: {
  host: FleetHost
  actions: FleetActions
}): React.JSX.Element {
  const t = useTranslate()
  const [busy, setBusy] = useState(false)
  return (
    <FleetDialogFrame
      title={t('fleet.role.stopTitle', 'Stop using {{name}} as a fleet worker?', {
        name: host.name
      })}
      description={t(
        'fleet.role.stopDescription',
        'No new work goes there. Its workers move to other hosts at their next turn end, or finish there; then it is a remote host only.'
      )}
      confirmLabel={t('fleet.role.stopConfirm', 'Stop using as worker')}
      busy={busy}
      onClose={actions.closeDialog}
      onConfirm={() => {
        setBusy(true)
        void actions
          .run('orchestration.fleetHostStopWorker', { host: host.environmentId })
          .then(() => actions.closeDialog())
      }}
    />
  )
}
