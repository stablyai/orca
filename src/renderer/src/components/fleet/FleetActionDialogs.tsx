import { useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { FleetHost } from '../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import { FleetDialogFrame } from './FleetDialogFrame'
import { FleetDrainDialog } from './FleetDrainDialog'
import {
  FleetBudgetDialog,
  FleetPoolBudgetDialog,
  FleetProjectLimitDialog
} from './FleetLimitDialogs'
import type { FleetActions } from './use-fleet-actions'
import { FleetTrustDialog } from './FleetTrustDialog'
import { FleetStopWorkerDialog, FleetUseAsWorkerDialog } from './FleetHostRoleDialogs'
import { FleetHostRemoveDialog } from './FleetHostRemoveDialog'

/** Whichever fleet dialog is open now. */
export function FleetActionDialogs({
  actions,
  hosts,
  target,
  selfLabel = null
}: {
  actions: FleetActions
  hosts: FleetHost[]
  target: RuntimeClientTarget
  selfLabel?: string | null
}): React.JSX.Element | null {
  const t = useTranslate()
  const self = selfLabel ?? t('fleet.coordinator.self', 'this coordinator')
  const hostName = (id: string | null): string =>
    id === null || id === 'local' ? self : (hosts.find((h) => h.environmentId === id)?.name ?? id)
  const dialog = actions.dialog
  switch (dialog?.kind) {
    case undefined:
      return null
    case 'drain':
      return (
        <FleetDrainDialog
          host={dialog.host}
          target={target}
          actions={actions}
          hostName={hostName}
        />
      )
    case 'budget':
      return <FleetBudgetDialog host={dialog.host} actions={actions} />
    case 'trust':
      return <FleetTrustDialog host={dialog.host} actions={actions} />
    case 'poolBudget':
      return <FleetPoolBudgetDialog pool={dialog.pool} actions={actions} />
    case 'projectLimit':
      return <FleetProjectLimitDialog project={dialog.project} actions={actions} />
    case 'useAsWorker':
      return <FleetUseAsWorkerDialog host={dialog.host} actions={actions} />
    case 'stopWorker':
      return <FleetStopWorkerDialog host={dialog.host} actions={actions} />
    case 'removeHost':
      return <FleetHostRemoveDialog host={dialog.host} actions={actions} />
    case 'suspendIdle':
      return <SuspendIdleDialog poolName={dialog.pool.pool.name} actions={actions} />
    case 'move':
      return (
        <MoveDialog
          title={dialog.worker.title ?? t('components.native-chat.workerDock.worker', 'Worker')}
          dispatchId={dialog.worker.dispatchId}
          from={dialog.host.environmentId}
          hosts={hosts}
          hostName={hostName}
          actions={actions}
        />
      )
  }
}

function SuspendIdleDialog({
  poolName,
  actions
}: {
  poolName: string
  actions: FleetActions
}): React.JSX.Element {
  const t = useTranslate()
  const [busy, setBusy] = useState(false)
  return (
    <FleetDialogFrame
      title={t('fleet.suspendDialog.title', 'Suspend idle members of {{name}}?', {
        name: poolName
      })}
      description={t(
        'fleet.suspendDialog.description',
        'Members with no work stop now and keep their volumes; the pool resumes them when work needs room.'
      )}
      confirmLabel={t('fleet.suspendDialog.confirm', 'Suspend')}
      busy={busy}
      onClose={actions.closeDialog}
      onConfirm={() => {
        setBusy(true)
        void actions
          .run('orchestration.fleetPoolSuspendIdle', { pool: poolName })
          .then(() => actions.closeDialog())
      }}
    />
  )
}

function MoveDialog({
  title,
  dispatchId,
  from,
  hosts,
  hostName,
  actions
}: {
  title: string
  dispatchId: string
  from: string
  hosts: FleetHost[]
  hostName: (id: string | null) => string
  actions: FleetActions
}): React.JSX.Element {
  const t = useTranslate()
  // Where placement would send work: live (or never watched), not draining, not the source.
  // Paired servers and pool members only (bounded), never the SSH host catalog; fleet workers only.
  const choices = hosts.filter(
    (h) =>
      h.environmentId !== from &&
      !h.drain &&
      (h.fleetRole === undefined || h.fleetRole === 'worker') &&
      (h.leaseState === null || h.leaseState === 'live')
  )
  const [to, setTo] = useState<string | null>(choices[0]?.environmentId ?? null)
  const [busy, setBusy] = useState(false)
  return (
    <FleetDialogFrame
      title={t('fleet.moveDialog.title', 'Move {{name}}?', { name: title })}
      description={t(
        'fleet.moveDialog.queuedDescription',
        'It moves now if it is resting. If it is in a turn, the move is queued and runs when that turn ends; it continues there from that turn.'
      )}
      confirmLabel={t('fleet.moveDialog.confirm', 'Move')}
      busy={busy}
      disabled={to === null}
      onClose={actions.closeDialog}
      onConfirm={() => {
        setBusy(true)
        if (to !== null) {
          void actions.move(dispatchId, to).then(() => actions.closeDialog())
        }
      }}
    >
      {choices.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {t('fleet.moveDialog.none', 'No other live host takes work now.')}
        </p>
      ) : (
        <Select value={to ?? undefined} onValueChange={setTo}>
          <SelectTrigger aria-label={t('fleet.moveDialog.target', 'Target host')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {choices.map((h) => (
              <SelectItem key={h.environmentId} value={h.environmentId}>
                {hostName(h.environmentId)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    </FleetDialogFrame>
  )
}
