import { useShallow } from '@/store/shallow'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import { useAppStoreFields } from '@/store/use-app-store-keys'

const EMPTY_PENDING_STARTUP: Readonly<Record<string, unknown>> = Object.freeze({})

/** Subscribe only to this worktree’s startup presence so unrelated startups cannot rerender it; empty steady state allocates nothing. */
export function usePendingStartupParkPresence(
  terminalTabs: readonly TerminalTab[]
): Readonly<Record<string, unknown>> {
  return useAppStoreFields(
    ['pendingStartupByTabId'],
    useShallow((state) => {
      let presence: Record<string, true> | null = null
      for (const tab of terminalTabs) {
        if (state.pendingStartupByTabId[tab.id] !== undefined) {
          if (presence == null) {
            presence = {}
          }
          presence[tab.id] = true
        }
      }
      return presence ?? EMPTY_PENDING_STARTUP
    })
  )
}
