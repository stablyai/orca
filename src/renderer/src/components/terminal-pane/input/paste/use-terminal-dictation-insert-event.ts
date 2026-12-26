import { useEffect } from 'react'
import { registerDictationTerminalTarget } from '@/components/dictation/dictation-insertion-target'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import {
  resolvePasteIngestHostPlatform,
  waitForAgentPasteEnterDelay
} from '@/lib/agent-session/messaging/paste/agent-paste-enter-delay'
import type { PtyTransport } from '../../pty-transport/pty-transport-types'
import { remotePtyOwnerMachineForPtyId } from '@/runtime/hosted-terminals/identity/pty-owner-machine-platform'
import { handleTerminalProgrammaticTextPaste } from './terminal-programmatic-text-paste'

export function useTerminalDictationInsertEvent({
  isActiveRef,
  managerRef,
  paneTransportsRef,
  tabId,
  worktreeId
}: {
  isActiveRef: React.RefObject<boolean>
  managerRef: React.RefObject<PaneManager | null>
  paneTransportsRef: React.RefObject<Map<number, PtyTransport>>
  tabId: string
  worktreeId?: string
}): void {
  // Dictation finishes into the pane it started in, even if this tab was switched away meanwhile.
  useEffect(
    () =>
      registerDictationTerminalTarget(tabId, {
        insert: (text, paneId) =>
          handleTerminalProgrammaticTextPaste({
            detail: { tabId, text, paneId },
            tabId,
            worktreeId,
            getManager: () => managerRef.current,
            getPaneTransports: () => paneTransportsRef.current,
            // A hidden tab's terminal must not take focus from where the user went.
            focusAfterPaste: () => isActiveRef.current
          }),
        pressEnter: async (paneId, stillQueued, pasteBytes) => {
          const transport = paneTransportsRef.current.get(paneId)
          const ptyId = transport?.getPtyId()
          // Like an agent prompt paste: wait for host ingest of the bracketed paste before Enter (#16680).
          await waitForAgentPasteEnterDelay(
            transport?.getRemotePlatform?.() ??
              resolvePasteIngestHostPlatform(ptyId ? remotePtyOwnerMachineForPtyId(ptyId) : null),
            pasteBytes
          )
          if (!stillQueued()) {
            return
          }
          // Pane restart swaps the transport/PTY during the wait; don't Enter a replacement session.
          const currentTransport = paneTransportsRef.current.get(paneId)
          if (currentTransport !== transport || currentTransport?.getPtyId() !== ptyId) {
            return
          }
          managerRef.current
            ?.getPanes()
            .find((pane) => pane.id === paneId)
            ?.terminal.input('\r')
        }
      }),
    [isActiveRef, managerRef, paneTransportsRef, tabId, worktreeId]
  )
}
