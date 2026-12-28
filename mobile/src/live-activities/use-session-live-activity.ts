import type { MobileSessionTab } from '../session/tabs/mobile-session-tabs'

export function useSessionLiveActivity(_model: {
  worktreeId: string
  activeSessionTab: MobileSessionTab | null | undefined
}): void {}
