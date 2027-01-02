import { useRef } from 'react'
import { createInitialSessionAutoCreateState } from '../../terminal/session/creation/use-initial-session-terminal-autocreate'
import type { MobileSessionGroups } from '../mobile-session-groups'
import type { SwitchSessionTabOptions } from './mobile-session-tab-switching-scope'
import type { MobileSessionTab, MobileSessionTabType } from './mobile-session-tabs'
import type { PendingSessionSelection } from './pending-session-selection'

/** Which tab is in front, and what is still on its way there. */
export function useSessionSelection({
  sessionTabs,
  activeSessionTabId
}: MobileSessionGroups['tabState']) {
  const activeHandleRef = useRef<string | null>(null)
  const activeSessionTabTypeRef = useRef<MobileSessionTabType | null>(null)
  const pendingSelectionRef = useRef<PendingSessionSelection | null>(null)
  const pendingBrowserFocusPageIdRef = useRef<string | null>(null)
  const switchSessionTabRef = useRef<
    ((tab: MobileSessionTab, options?: SwitchSessionTabOptions) => void) | null
  >(null)
  const pendingTerminalActivationAttemptRef = useRef<{ readonly key: string } | null>(null)
  const handleCreateBrowserRef = useRef<
    | ((
        rawUrl?: string,
        onBusy?: (ready: Promise<boolean>) => void,
        tappedLink?: boolean
      ) => Promise<boolean>)
    | null
  >(null)
  // The page a tapped link is opening; while it is the one awaiting focus, its tab saves a way back.
  const linkTabRef = useRef<{ pageId: string | null; onShow: ((tabId: string) => void) | null }>({
    pageId: null,
    onShow: null
  })
  const initialSessionAutoCreateRef = useRef(createInitialSessionAutoCreateState())
  const activeSessionTab = sessionTabs.find((tab) => tab.id === activeSessionTabId) ?? null
  return {
    activeHandleRef,
    activeSessionTabTypeRef,
    pendingSelectionRef,
    pendingBrowserFocusPageIdRef,
    switchSessionTabRef,
    pendingTerminalActivationAttemptRef,
    handleCreateBrowserRef,
    linkTabRef,
    initialSessionAutoCreateRef,
    activeSessionTab
  }
}
