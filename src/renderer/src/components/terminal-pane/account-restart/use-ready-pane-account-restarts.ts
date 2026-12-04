import { useCallback, useEffect } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useAppStore } from '../../../store'
import {
  onQueuedRestartPaneBound,
  selectReadyAccountRestartPtyIds
} from './pane-account-restart-readiness'
import type { TerminalPaneCloseController } from '../layout/close/use-terminal-pane-close-actions'
import type { usePaneProcessRestart } from '../process-exit/use-pane-process-restart'
import type { usePaneAccountRestartStartup } from './use-pane-account-restart-startup'
import { refuseWindowsCodexAccountRestart } from '@/lib/agent-session/accounts/agent-account-restart-startup'

export function useReadyPaneAccountRestarts({
  consumePendingPaneAccountRestart,
  managerRef,
  paneTransportsRef,
  tabId,
  buildAccountRestartStartup,
  handleRestartPane,
  panePtyLayoutBindings
}: Pick<
  TerminalPaneCloseController,
  'consumePendingPaneAccountRestart' | 'managerRef' | 'paneTransportsRef' | 'tabId'
> & {
  buildAccountRestartStartup: ReturnType<
    typeof usePaneAccountRestartStartup
  >['buildAccountRestartStartup']
  handleRestartPane: ReturnType<typeof usePaneProcessRestart>['handleRestartPane']
  panePtyLayoutBindings: TerminalPaneCloseController['savedLayout']['ptyIdsByLeafId']
}) {
  // Why primitive ids: another tab's queued restart stays shallow-equal and skips this pane.
  const queuedRestartPtyIds = useAppStore(
    useShallow((state) => selectReadyAccountRestartPtyIds(state, tabId))
  )
  const runQueuedAccountRestarts = useCallback(() => {
    const manager = managerRef.current
    const ready = selectReadyAccountRestartPtyIds(useAppStore.getState(), tabId)
    if (!manager || ready.length === 0) {
      return
    }
    for (const pane of manager.getPanes()) {
      const ptyId = paneTransportsRef.current.get(pane.id)?.getPtyId()
      if (!ptyId || !ready.includes(ptyId)) {
        continue
      }
      const agent = consumePendingPaneAccountRestart(ptyId)
      if (!agent) {
        continue
      }
      const restart = () => {
        const startup = buildAccountRestartStartup(agent, pane.leafId)
        if (startup) {
          // Why: one Claude switch restarts many panes at once; none was the one the user clicked.
          handleRestartPane(pane.id, startup, { focus: agent === 'codex' })
        }
      }
      const refused = refuseWindowsCodexAccountRestart(agent, ptyId)
      if (typeof refused === 'boolean') {
        if (!refused) {
          restart()
        }
        continue
      }
      void refused
        .then((blocked) => {
          const state = useAppStore.getState()
          if (blocked || state.pendingPaneAccountRestarts[ptyId]) {
            return
          }
          if (
            managerRef.current === manager &&
            paneTransportsRef.current.get(pane.id)?.getPtyId() === ptyId
          ) {
            restart()
          } else if (state.terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId?.[pane.leafId] === ptyId) {
            state.queuePaneAccountRestarts([ptyId], agent)
          }
        })
        .catch(() => useAppStore.getState().reopenCodexRestartPrompt(ptyId))
    }
  }, [
    buildAccountRestartStartup,
    consumePendingPaneAccountRestart,
    handleRestartPane,
    managerRef,
    paneTransportsRef,
    tabId
  ])
  useEffect(() => {
    runQueuedAccountRestarts()
  }, [panePtyLayoutBindings, queuedRestartPtyIds, runQueuedAccountRestarts])
  // Why a microtask: the bind fires inside the connection handler, which must finish before a restart replaces it.
  useEffect(
    () => onQueuedRestartPaneBound(tabId, () => queueMicrotask(runQueuedAccountRestarts)),
    [runQueuedAccountRestarts, tabId]
  )
}
