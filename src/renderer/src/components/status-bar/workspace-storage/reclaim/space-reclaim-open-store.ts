import { create } from 'zustand'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'

type SpaceReclaimOpenState = {
  hostId: ExecutionHostId | null
  open: (hostId: ExecutionHostId) => void
  close: () => void
}

/** Which host's "Free up space" dialog is open; the status bar, Space and Fleet open it. */
export const useSpaceReclaimOpen = create<SpaceReclaimOpenState>((set) => ({
  hostId: null,
  open: (hostId) => set({ hostId }),
  close: () => set({ hostId: null })
}))

export function openSpaceReclaim(hostId: ExecutionHostId): void {
  useSpaceReclaimOpen.getState().open(hostId)
}
