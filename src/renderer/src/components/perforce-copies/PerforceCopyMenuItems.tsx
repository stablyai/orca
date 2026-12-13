import { Layers } from 'lucide-react'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { isPerforceRepo } from '../../../../shared/repository/repo-kind'
import type { Repo } from '../../../../shared/repository/repo-types'

/** Project-menu entry for a Perforce project; its copies are made with Create workspace. */
export function PerforceCopyMenuItems({ repo }: { repo: Repo }) {
  const t = useTranslate()
  const openModal = appStoreActions.openModal
  if (!isPerforceRepo(repo)) {
    return null
  }
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuItem
        onSelect={() =>
          openModal('perforce-copies', { repoId: repo.id, hostId: getRepoExecutionHostId(repo) })
        }
      >
        <Layers className="size-3.5" />
        {t('perforce.copies.manage', 'Manage Perforce copies…')}
      </DropdownMenuItem>
    </>
  )
}
