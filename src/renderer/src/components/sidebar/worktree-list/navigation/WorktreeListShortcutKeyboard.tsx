import { useRef } from 'react'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { getPinnedWorktreeDisplayPolicy } from '../../../../../../shared/sidebar-list/row-types'
import { computeUnmountedSidebarRows } from '../listing/visible-worktrees'
import type { HostSectionRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import { selectSidebarCycleOrigin } from './sidebar-keyboard-cycle-state'
import { useWorktreeListKeyboardNavigation } from './use-keyboard'

const NO_ROWS: HostSectionRow[] = []
const ignoreScrollInput = (): void => {}

/** Until the viewport mounts, keep both sections in the cycle and read pending rows only on a step. */
export function WorktreeListShortcutKeyboard({
  onPendingFocus
}: {
  onPendingFocus?: () => void
}): null {
  const scrollRef = useRef<HTMLDivElement>(null)
  const activeWorktreeId = useAppStoreFields(
    ['activeView', 'activeWorkspaceKey', 'activeWorktreeId'],
    selectSidebarCycleOrigin
  )
  const activeWorkspaceExecutionHostId = useAppStoreKey(
    'activeWorkspaceExecutionHostId',
    (activeWorkspaceExecutionHostId) => activeWorkspaceExecutionHostId ?? null
  )
  const activeModal = useAppStoreKey('activeModal')
  useWorktreeListKeyboardNavigation({
    rows: NO_ROWS,
    activeWorktreeId,
    activeWorkspaceExecutionHostId,
    pinnedDisplayPolicy: useAppStoreKey('settings', getPinnedWorktreeDisplayPolicy),
    readPendingRows: onPendingFocus ? computeUnmountedSidebarRows : undefined,
    onPendingFocus,
    scrollRef,
    activeModal,
    markDirectScrollInput: ignoreScrollInput
  })
  return null
}
