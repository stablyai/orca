import { useMemo } from 'react'
import { toast } from 'sonner'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import { PerforceCopyDeleteDialog } from './PerforceCopyDeleteDialog'
import type { PerforceCopyDeleteTarget } from './perforce-copy-target'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { useTranslate } from '@/i18n/use-translate'

function readTarget(data: Record<string, unknown>): PerforceCopyDeleteTarget | null {
  const { repoId, sourcePath, copyName } = data
  const host = typeof data.hostId === 'string' ? parseExecutionHostId(data.hostId) : null
  return typeof repoId === 'string' &&
    typeof sourcePath === 'string' &&
    typeof copyName === 'string' &&
    host
    ? { repoId, hostId: host.id, sourcePath, copyName }
    : null
}

/** The `delete-perforce-copy` modal, opened from any sidebar delete of a Perforce copy. */
export default function PerforceCopyDeleteModal() {
  const t = useTranslate()
  const modalData = useAppStoreKey('modalData')
  const closeModal = appStoreActions.closeModal
  // Why memo: the dialog starts over for a new target object, so a sidebar re-render must not make one.
  const target = useMemo(() => readTarget(modalData), [modalData])
  return (
    <PerforceCopyDeleteDialog
      target={target}
      onClose={closeModal}
      onDeleted={(result) => {
        toast.success(
          t('perforce.copies.deleted', 'Deleted Perforce copy {{name}}', {
            name: result.name
          }),
          {
            description: result.note ?? undefined
          }
        )
      }}
    />
  )
}
