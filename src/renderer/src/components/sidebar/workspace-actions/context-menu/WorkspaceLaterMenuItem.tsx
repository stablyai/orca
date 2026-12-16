import { Flag } from 'lucide-react'
import { useStore } from 'zustand'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import {
  gridViewStore,
  isWorkspaceLater,
  toggleWorkspaceLater
} from '@/lib/workspace/grid-view/grid-view-core-store'
import { useCanUseGridView } from '@/lib/workspace/grid-view/grid-view-store'

/** Tags or untags the workspace "come back later", in the grid or not. */
export function WorkspaceLaterMenuItem({
  worktreeId,
  disabled
}: {
  worktreeId: string
  disabled: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const available = useCanUseGridView()
  const later = useStore(gridViewStore, (state) => isWorkspaceLater(state, worktreeId))
  if (!available) {
    return null
  }
  return (
    <DropdownMenuItem onSelect={() => toggleWorkspaceLater(worktreeId)} disabled={disabled}>
      <Flag className="size-3.5" />
      {later
        ? t('gridView.menu.clearLater', 'Clear Come Back Later')
        : t('gridView.menu.later', 'Come Back Later')}
    </DropdownMenuItem>
  )
}
