import { create } from 'zustand'

type BotRightSidebarBadgeState = {
  workspaceKey: string | null
  needsYou: number
  connectorsNeedingOwner: number
  setCounts: (workspaceKey: string | null, needsYou: number, connectorsNeedingOwner: number) => void
}

/** Bridges lazy-loaded bot badge hooks into RightSidebar without pulling bot activity modules into non-bot workspaces. */
export const useBotRightSidebarBadgeStore = create<BotRightSidebarBadgeState>((set) => ({
  workspaceKey: null,
  needsYou: 0,
  connectorsNeedingOwner: 0,
  setCounts: (workspaceKey, needsYou, connectorsNeedingOwner) =>
    set((current) =>
      current.workspaceKey === workspaceKey &&
      current.needsYou === needsYou &&
      current.connectorsNeedingOwner === connectorsNeedingOwner
        ? current
        : { workspaceKey, needsYou, connectorsNeedingOwner }
    )
}))
