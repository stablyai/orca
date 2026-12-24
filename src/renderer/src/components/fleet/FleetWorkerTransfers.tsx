import { errorMessage } from '#shared/errors/error-message'
import { useEffect, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { WorkerTransfer } from '../../../../shared/orchestration/transfer/worker-transfer-contract'
import { workerTransferText } from '../../../../shared/orchestration/transfer/worker-transfer-text'
import type { FleetActions } from './use-fleet-actions'

type TransfersState =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'list'; transfers: WorkerTransfer[] }

/** The commits and files a worker shared or got, read from its coordinator when shown. */
export function FleetWorkerTransfers({
  dispatchId,
  actions
}: {
  dispatchId: string
  actions: FleetActions
}): React.JSX.Element {
  const t = useTranslate()
  const [state, setState] = useState<TransfersState>({ kind: 'loading' })
  useEffect(() => {
    let live = true
    actions.listTransfers(dispatchId).then(
      (transfers) => live && setState({ kind: 'list', transfers }),
      (error: unknown) => live && setState({ kind: 'error', message: errorMessage(error) })
    )
    return () => {
      live = false
    }
  }, [actions, dispatchId])
  if (state.kind === 'loading') {
    return <p className="mt-0.5 text-muted-foreground">{t('fleet.transfer.loading', 'Loading…')}</p>
  }
  if (state.kind === 'error') {
    return <p className="mt-0.5 truncate text-destructive">{state.message}</p>
  }
  if (state.transfers.length === 0) {
    return (
      <p className="mt-0.5 text-muted-foreground">
        {t('fleet.transfer.none', 'Nothing shared with or from this worker yet')}
      </p>
    )
  }
  return (
    <ul className="mt-0.5 space-y-0.5 text-muted-foreground">
      {state.transfers.map((transfer) => (
        <li key={transfer.id} className="truncate font-mono" title={transfer.files.join('\n')}>
          {workerTransferText(t, transfer, dispatchId)}
        </li>
      ))}
    </ul>
  )
}
