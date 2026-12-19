import { useContext, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { HostCombobox, type HostComboboxOption } from '@/components/host-picker/HostCombobox'
import type { WorkerDockRowView } from './WorkerDockRow'
import { WorkerDockMoveContext, type WorkerDockMoveTarget } from './worker-dock-move'
import { fleetTrustChoice } from '../../../../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-text'
import { workerMoveTargetDetail } from '../../../../../../../shared/orchestration/fleet-dashboard/worker-move-targets'

/** A running worker's "Move to…": this coordinator or a fleet worker, each with its trust and free
 *  RAM; a paired server that is a remote host only is listed disabled (Fleet makes it a worker). */
export function WorkerDockMoveMenu({ row, pending }: { row: WorkerDockRowView; pending: boolean }) {
  const t = useTranslate()
  const mover = useContext(WorkerDockMoveContext)
  const [choices, setChoices] = useState<readonly WorkerDockMoveTarget[] | null>(null)
  if (!mover) {
    return null
  }
  const here = t('components.native-chat.workerDock.moveHere', 'This computer')
  const options: HostComboboxOption[] =
    choices === null
      ? [
          {
            id: '',
            label: t('components.native-chat.workerDock.moveLoading', 'Loading computers…'),
            disabled: true
          }
        ]
      : choices.length === 0
        ? [
            {
              id: '',
              label: t(
                'components.native-chat.workerDock.moveNoTargets',
                'No other computer is paired'
              ),
              disabled: true
            }
          ]
        : toOptions(choices, here, t)
  return (
    <HostCombobox
      value=""
      size="xs"
      disabled={pending}
      placeholder={t('components.native-chat.workerDock.moveTo', 'Move to…')}
      ariaLabel={t(
        'components.native-chat.workerDock.moveName',
        'Move {{name}} to another computer',
        { name: row.name }
      )}
      options={options}
      onOpenChange={(open) => {
        if (open) {
          setChoices(null)
          void mover.loadTargets().then(setChoices, () => setChoices([]))
        }
      }}
      onChange={(id) => {
        const chosen = choices?.find((choice) => choice.id === id)
        if (chosen && chosen.worker !== false) {
          mover.move(row, chosen)
        }
      }}
    />
  )
}

function toOptions(
  choices: readonly WorkerDockMoveTarget[],
  here: string,
  t: ReturnType<typeof useTranslate>
): HostComboboxOption[] {
  const workersFirst = choices.toSorted(
    (a, b) => Number(a.worker === false) - Number(b.worker === false)
  )
  return workersFirst.map((choice) => {
    const label = choice.name ?? here
    if (choice.worker === false) {
      return {
        id: choice.id,
        label,
        detail: t('components.native-chat.workerDock.moveNotWorker', 'not a worker'),
        description: t(
          'components.native-chat.workerDock.moveNotWorkerHint',
          'Not a worker: make it one in Fleet.'
        ),
        disabled: true
      }
    }
    const detail = workerMoveTargetDetail(t, choice, (tier) => fleetTrustChoice(t, tier).label)
    return detail ? { id: choice.id, label, detail } : { id: choice.id, label }
  })
}
