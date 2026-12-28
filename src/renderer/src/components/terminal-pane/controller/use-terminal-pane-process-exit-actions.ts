import { useCallback, useEffect } from 'react'
import { registerPaneAgentRestartExecutor } from '@/lib/agent-session/resume/pane-agent-restart'
import { parseRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import { usePaneAccountRestartStartup } from '../account-restart/use-pane-account-restart-startup'
import { usePaneProcessRestart } from '../process-exit/use-pane-process-restart'
import { useExitedPaneActions } from '../process-exit/use-exited-pane-actions'
import { useSavedPanePtyBindings } from '../layout/ownership/use-saved-pane-pty-bindings'
import { useReadyPaneAccountRestarts } from '../account-restart/use-ready-pane-account-restarts'

import type { TerminalPaneGroups } from './terminal-pane-groups'

export function useTerminalPaneProcessExitActions(
  groups: Pick<
    TerminalPaneGroups,
    | 'tabSurface'
    | 'paneHost'
    | 'chatOwner'
    | 'errors'
    | 'paneProcess'
    | 'ptyCallbacks'
    | 'savedTab'
    | 'storeActions'
    | 'launch'
    | 'bannerActions'
    | 'startupActions'
    | 'ptyBindings'
    | 'closeActions'
  >
) {
  const { buildAccountRestartStartup } = usePaneAccountRestartStartup(groups)
  const { handleRestartPane } = usePaneProcessRestart(groups)
  const processExitActions = useExitedPaneActions({ ...groups, handleRestartPane })
  const { panePtyLayoutBindings } = useSavedPanePtyBindings(groups)
  const { tabId } = groups.tabSurface
  const { managerRef, paneTransportsRef } = groups.paneHost

  const findPane = useCallback(
    (leafId: string) =>
      managerRef.current?.getPanes().find((candidate) => candidate.leafId === leafId),
    [managerRef]
  )
  const livePtyId = useCallback(
    (leafId: string) => {
      const pane = findPane(leafId)
      const transport = pane ? paneTransportsRef.current.get(pane.id) : undefined
      return transport?.isConnected() ? transport.getPtyId() : null
    },
    [findPane, paneTransportsRef]
  )
  // A chat's Resume or Start new session restarts its pane in place, as an account switch does.
  useEffect(
    () =>
      registerPaneAgentRestartExecutor(tabId, {
        run: (leafId, startup) => {
          const pane = findPane(leafId)
          if (!pane) {
            return false
          }
          handleRestartPane(pane.id, startup, { focus: false })
          return true
        },
        ptyId: livePtyId,
        // An ended host terminal has no shell left to stop; the local restart creates a new one. One still
        // recovering its connection keeps its host shell, and that host's pending restart.
        hostTerminal: (leafId) => {
          const pane = findPane(leafId)
          const transport = pane ? paneTransportsRef.current.get(pane.id) : undefined
          const ptyId =
            transport && (transport.isConnected() || transport.ownsRecovery?.() === true)
              ? transport.getPtyId()
              : null
          const remote = ptyId ? parseRemoteRuntimePtyId(ptyId) : null
          return remote?.environmentId
            ? { environmentId: remote.environmentId, handle: remote.handle }
            : null
        }
      }),
    [findPane, handleRestartPane, livePtyId, paneTransportsRef, tabId]
  )

  useReadyPaneAccountRestarts({
    ...groups,
    buildAccountRestartStartup,
    handleRestartPane,
    panePtyLayoutBindings
  })

  return processExitActions
}
