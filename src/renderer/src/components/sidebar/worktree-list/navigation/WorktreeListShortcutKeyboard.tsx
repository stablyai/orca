import { useRef } from 'react'
import { useAppStore } from '@/store'
import type { HostSectionRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import { selectSidebarCycleOrigin } from './sidebar-keyboard-cycle-state'
import { useWorktreeListKeyboardNavigation } from './use-keyboard'

const NO_ROWS: HostSectionRow[] = []
const ignoreScrollInput = (): void => {}

/** The workspace shortcuts while Projects lists no row (empty, or filtered empty): the viewport
 *  that owns them isn't mounted then, yet Previous/Next must still reach the Bots rows. */
export function WorktreeListShortcutKeyboard(): null {
  const scrollRef = useRef<HTMLDivElement>(null)
  const activeWorktreeId = useAppStore(selectSidebarCycleOrigin)
  const activeWorkspaceExecutionHostId = useAppStore(
    (s) => s.activeWorkspaceExecutionHostId ?? null
  )
  const activeModal = useAppStore((s) => s.activeModal)
  useWorktreeListKeyboardNavigation({
    rows: NO_ROWS,
    activeWorktreeId,
    activeWorkspaceExecutionHostId,
    // No rows, so where pinned rows show doesn't matter.
    pinnedDisplayPolicy: 'single-location',
    scrollRef,
    activeModal,
    markDirectScrollInput: ignoreScrollInput
  })
  return null
}
