import { useEffect } from 'react'
import { PASTE_TERMINAL_TEXT_EVENT, type PasteTerminalTextDetail } from '@/constants/terminal'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import type { PtyTransport } from '../../pty-transport/pty-transport-types'
import { handleTerminalProgrammaticTextPaste } from './terminal-programmatic-text-paste'
import { createTabWindowEventRouter } from '../../mounting/terminal-tab-window-event-router'

const registerProgrammaticPasteHandler =
  createTabWindowEventRouter<PasteTerminalTextDetail>(PASTE_TERMINAL_TEXT_EVENT)

export function useTerminalProgrammaticPasteEvent({
  tabId,
  managerRef,
  paneTransportsRef
}: {
  tabId: string
  managerRef: React.RefObject<PaneManager | null>
  paneTransportsRef: React.RefObject<Map<number, PtyTransport>>
}): void {
  useEffect(() => {
    return registerProgrammaticPasteHandler(tabId, (detail) => {
      void handleTerminalProgrammaticTextPaste({
        detail,
        tabId,
        getManager: () => managerRef.current,
        getPaneTransports: () => paneTransportsRef.current
      })
    })
  }, [tabId, managerRef, paneTransportsRef])
}
