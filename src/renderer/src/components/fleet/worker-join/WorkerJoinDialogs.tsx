import { useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { FleetDialogFrame } from '../FleetDialogFrame'
import { WorkerJoinLinkDialog } from './WorkerJoinLinkDialog'
import { JoinablePoolDialog } from './JoinablePoolDialog'
import type { WorkerJoin } from './use-worker-join'
import type { WorkerJoinDialogs as Dialogs } from './worker-join-dialog-state'

/** Whichever worker-join dialog is open now. */
export function WorkerJoinDialogs({
  join,
  dialogs
}: {
  join: WorkerJoin
  dialogs: Dialogs
}): React.JSX.Element | null {
  const dialog = dialogs.dialog
  switch (dialog?.kind) {
    case undefined:
      return null
    case 'link':
      return <WorkerJoinLinkDialog join={join} onClose={dialogs.close} />
    case 'pool':
      return <JoinablePoolDialog join={join} onClose={dialogs.close} />
    case 'editPool':
      return <JoinablePoolDialog join={join} pool={dialog.pool} onClose={dialogs.close} />
    case 'remove':
      return (
        <ConfirmDialog
          kind="remove"
          name={dialog.worker.name}
          onClose={dialogs.close}
          onConfirm={() => join.removeWorker(dialog.worker.environmentId)}
        />
      )
    case 'deletePool':
      return (
        <ConfirmDialog
          kind="deletePool"
          name={dialog.pool}
          onClose={dialogs.close}
          onConfirm={() => join.deletePool(dialog.pool)}
        />
      )
  }
}

function ConfirmDialog({
  kind,
  name,
  onConfirm,
  onClose
}: {
  kind: 'remove' | 'deletePool'
  name: string
  onConfirm: () => Promise<boolean>
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [busy, setBusy] = useState(false)
  const remove = kind === 'remove'
  return (
    <FleetDialogFrame
      title={
        remove
          ? t('fleet.join.removeDialog.title', 'Remove {{name}} from the fleet?', { name })
          : t('fleet.join.deletePoolDialog.title', 'Delete pool {{name}}?', { name })
      }
      description={
        remove
          ? t(
              'fleet.join.removeDialog.description',
              'It drains first: new work stops and running turns finish or move. Then it is unpaired and retired: it cannot join again with this installation. For a pool member, also scale the pool down in the cluster.'
            )
          : t(
              'fleet.join.deletePoolDialog.description',
              'Its join links stop working and its members drain and leave. Delete the deployment in the cluster as well.'
            )
      }
      confirmLabel={
        remove
          ? t('fleet.join.removeDialog.confirm', 'Remove')
          : t('fleet.join.deletePoolDialog.confirm', 'Delete pool')
      }
      busy={busy}
      onClose={onClose}
      onConfirm={() => {
        setBusy(true)
        void onConfirm().then(onClose)
      }}
    />
  )
}
