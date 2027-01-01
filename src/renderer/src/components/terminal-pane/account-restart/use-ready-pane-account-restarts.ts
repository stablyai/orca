import { useCallback, useEffect } from 'react'
import { useShallow } from '@/store/shallow'
import { warnRunningSessionsUnchecked } from '@/lib/provider-accounts/account-switch-unchecked-toast'
import { useAppStore } from '../../../store'
import {
  confirmQueuedAccountRestart,
  onQueuedRestartPaneBound,
  selectReadyAccountRestartPtyIds
} from './pane-account-restart-readiness'
import { isFocusInsideOrUnclaimed } from '@/lib/pane-manager/pane-focus/pane-overlay-focus'
import { callOffRestartTypedIn } from '@/lib/provider-accounts/restart-typing-hold'
import { verifyCodexBulkRestartConsentAtClaim } from './codex-bulk-restart-claim'
import { isCodexRestartHostAway } from './codex-restart-availability'
import { recheckLateCodexRestart } from './codex-restart-foreground-check'
import type { TerminalPaneGroups } from '../controller/terminal-pane-groups'
import type { usePaneProcessRestart } from '../process-exit/use-pane-process-restart'
import type { usePaneAccountRestartStartup } from './use-pane-account-restart-startup'

export function useReadyPaneAccountRestarts({
  tabSurface,
  paneHost,
  storeActions,
  buildAccountRestartStartup,
  handleRestartPane,
  panePtyLayoutBindings
}: Pick<TerminalPaneGroups, 'tabSurface' | 'paneHost' | 'storeActions'> & {
  buildAccountRestartStartup: ReturnType<
    typeof usePaneAccountRestartStartup
  >['buildAccountRestartStartup']
  handleRestartPane: ReturnType<typeof usePaneProcessRestart>['handleRestartPane']
  panePtyLayoutBindings: TerminalPaneGroups['savedTab']['savedLayout']['ptyIdsByLeafId']
}) {
  const { tabId, worktreeId } = tabSurface
  const { managerRef, paneTransportsRef } = paneHost
  const { consumePendingPaneAccountRestart } = storeActions
  // Why primitive ids: another tab's queued restart stays shallow-equal and skips this pane.
  const queuedRestartPtyIds = useAppStore(
    useShallow((state) => selectReadyAccountRestartPtyIds(state, tabId))
  )
  const runQueuedAccountRestarts = useCallback(() => {
    const manager = managerRef.current
    const storeState = useAppStore.getState()
    const ready = selectReadyAccountRestartPtyIds(storeState, tabId)
    if (!manager || ready.length === 0) {
      return
    }
    const tab = storeState.tabsByWorktree[worktreeId]?.find((candidate) => candidate.id === tabId)
    manager.getPanes().forEach(async (pane) => {
      const ptyId = paneTransportsRef.current.get(pane.id)?.getPtyId()
      if (!ptyId || !ready.includes(ptyId)) {
        return
      }
      if (
        (storeState.pendingPaneAccountRestarts[ptyId] !== 'codex' &&
          !(await confirmQueuedAccountRestart(ptyId, tab))) ||
        managerRef.current !== manager ||
        paneTransportsRef.current.get(pane.id)?.getPtyId() !== ptyId
      ) {
        return
      }
      let focusOnRestart = true
      const currentState = useAppStore.getState()
      if (currentState.pendingPaneAccountRestarts[ptyId] === 'codex') {
        if (
          isCodexRestartHostAway(
            ptyId,
            tabId,
            worktreeId,
            currentState.runtimeStatusByEnvironmentId
          )
        ) {
          currentState.reopenCodexRestartPrompt(ptyId)
          return
        }
        const verification = verifyCodexBulkRestartConsentAtClaim(currentState, {
          ptyId,
          worktreeId,
          tabId,
          leafId: pane.leafId,
          startupCwd: tab?.startupCwd ?? null,
          shellOverride: tab?.shellOverride
        })
        if (!verification.allowed) {
          currentState.reopenCodexRestartPrompt(ptyId)
          return
        }
        if (recheckLateCodexRestart(ptyId)) {
          return
        }
        // The user may have moved on while the host answered.
        focusOnRestart = verification.focusOnRestart && isFocusInsideOrUnclaimed(pane.container)
      }
      if (callOffRestartTypedIn(ptyId, { worktreeId, tabId, leafId: pane.leafId })) {
        return
      }
      const agent = consumePendingPaneAccountRestart(ptyId)
      const startup = agent ? buildAccountRestartStartup(agent, pane.leafId) : null
      if (agent && startup) {
        // Why: bulk/Claude switches restart many panes at once; only the clicked Codex pane steals focus.
        handleRestartPane(pane.id, startup, { focus: agent === 'codex' && focusOnRestart })
      } else if (agent === 'codex') {
        useAppStore.getState().reopenCodexRestartPrompt(ptyId)
      } else if (agent) {
        warnRunningSessionsUnchecked(agent)
      }
    })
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
