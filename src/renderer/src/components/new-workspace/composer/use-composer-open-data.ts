// What the New workspace dialog opened with, read once per open: switching workspaces behind the
// dialog must not move its Run on (Orca Cloud's active-workspace default).
import { useMemo } from 'react'
import { useAppStore } from '@/store/index'
import type { ComposerModalData } from './composer-modal-data'
import { activeWorkspaceHostId, withActiveWorkspaceRunOn } from '../run-on/active-workspace-run-on'

export function useComposerOpenData(): ComposerModalData | null {
  const visible = useAppStore((s) => s.activeModal === 'new-workspace-composer')
  const openedWith = useAppStore((s) => s.modalData as ComposerModalData | undefined)
  return useMemo(
    () => (visible ? withActiveWorkspaceRunOn(openedWith ?? {}, activeWorkspaceHostId()) : null),
    [visible, openedWith]
  )
}
