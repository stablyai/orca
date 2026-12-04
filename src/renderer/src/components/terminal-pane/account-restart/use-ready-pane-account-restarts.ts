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
import { requiresVerifiedWindowsCodexRestart } from '@/lib/agent-session/accounts/agent-account-restart-startup'
import {
  holdPaneResumeInPlace,
  isPaneResumingInPlace
} from '../session-restore/spawn-deferral/pane-spawn-deferral-registry'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import {
  reportCodexRestartRefusal,
  spawnWindowAccountReplacement
} from './detached/detached-pane-restart-spawn-context'
import { reapUnboundCodexPty } from './detached/detached-pane-restart-pty-release'
import { shouldRetainDisposedPaneSpawn } from '../pty-connection/spawn/disposed-spawn-retention'

export function useReadyPaneAccountRestarts({
  consumePendingPaneAccountRestart,
  managerRef,
  paneTransportsRef,
  tabId,
  worktreeId,
  buildAccountRestartStartup,
  handleRestartPane,
  panePtyLayoutBindings
}: Pick<
  TerminalPaneCloseController,
  'consumePendingPaneAccountRestart' | 'managerRef' | 'paneTransportsRef' | 'tabId' | 'worktreeId'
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
      const transport = paneTransportsRef.current.get(pane.id)
      const ptyId = transport?.getPtyId()
      if (!ptyId || !ready.includes(ptyId)) {
        continue
      }
      const agent = consumePendingPaneAccountRestart(ptyId)
      const startup = agent ? buildAccountRestartStartup(agent, pane.leafId) : null
      const state = useAppStore.getState()
      const tab = state.tabsByWorktree[worktreeId]?.find((candidate) => candidate.id === tabId)
      if (agent === 'codex' && tab && requiresVerifiedWindowsCodexRestart(state, tab)) {
        if (!startup || ORCA_LAYOUT_OWNER_IS_MAIN) {
          reportCodexRestartRefusal(ptyId)
          continue
        }
        const paneKey = makePaneKey(tabId, pane.leafId)
        if (isPaneResumingInPlace(paneKey)) {
          continue
        }
        const release = holdPaneResumeInPlace(paneKey, () => true)
        void spawnWindowAccountReplacement(state, tab, pane.leafId, ptyId, startup, {
          cols: pane.terminal.cols,
          rows: pane.terminal.rows,
          terminalKittyKeyboardProtocol: pane.terminal.options.vtExtensions?.kittyKeyboard === true
        })
          .then((spawned) => {
            const store = useAppStore.getState()
            const layout = store.terminalLayoutsByTabId[tabId]
            const boundId = layout?.ptyIdsByLeafId?.[pane.leafId]
            if (
              !shouldRetainDisposedPaneSpawn(store, worktreeId, tabId, pane.leafId) ||
              (boundId && boundId !== ptyId && boundId !== spawned.id)
            ) {
              reapUnboundCodexPty(spawned.id, 'stale mounted replacement')
              return
            }
            store.updateTabPtyId(tabId, spawned.id, ptyId)
            store.replaceTerminalLayoutPanePtyId(tabId, pane.leafId, spawned.id)
            store.clearCodexRestartNotice(ptyId)
            store.clearCodexRestartNotice(spawned.id)
            if (
              managerRef.current === manager &&
              manager.getPanes().includes(pane) &&
              paneTransportsRef.current.get(pane.id) === transport
            ) {
              handleRestartPane(pane.id, undefined, { focus: true, replacementPtyId: spawned.id })
            }
          })
          .catch((error: unknown) => {
            console.warn('[codex-restart] Windows pane restart failed:', error)
            reportCodexRestartRefusal(ptyId)
          })
          .finally(release)
      } else if (agent && startup) {
        // Why: one Claude switch restarts many panes at once; none was the one the user clicked.
        handleRestartPane(pane.id, startup, { focus: agent === 'codex' })
      }
    }
  }, [
    buildAccountRestartStartup,
    consumePendingPaneAccountRestart,
    handleRestartPane,
    managerRef,
    paneTransportsRef,
    tabId,
    worktreeId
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
