import { useAppStore } from '@/store/index'
import {
  clearPaneSpawnDeferral,
  setPaneSpawnDeferral
} from '@/lib/agent-session/resume/pane-spawn-deferral-registry'
import {
  installPaneAgentCompletion,
  type PaneAgentCompletionSession
} from '../agent-identity/pane-agent-completion'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PaneSessionBase } from '../pane-session-field-groups'

export type RestartReplacementOnShow = {
  restartReplacementPtyId?: string | null
}

type RestartReplacementOnShowSession = PaneSessionBase &
  RestartReplacementOnShow &
  PaneAgentCompletionSession &
  Pick<ConnectPanePtySession, 'spawnColdRestoreAgentResume' | 'wokenFromSleep'>

/** After confirmed service-restart death, replace on reveal with saved output and optional agent resume; never resume every hidden agent at once. */
export function armRestartReplacement(
  session: RestartReplacementOnShowSession,
  ptyId: string
): void {
  session.restartReplacementPtyId = ptyId
  if (session.deps.isVisibleRef.current) {
    // Deferred off the exit handler, as the hibernation wake is.
    queueMicrotask(() => consumeRestartReplacement(session))
  }
}

/** As above, but a pane in view offers its wake: nothing the user did asks for a new shell here. */
export function armSleptReplacement(session: RestartReplacementOnShowSession, ptyId: string): void {
  if (session.deps.isVisibleRef.current) {
    offerSleptReplacement(session, ptyId)
  }
  session.restartReplacementPtyId = ptyId
  // The pane still shows the rows its wake repaints.
  session.wokenFromSleep = true
}

/** Waits for Resume even when shown: a failed sleep puts its workspace back by itself. */
export function offerSleptReplacement(
  session: RestartReplacementOnShowSession,
  ptyId: string
): void {
  setPaneSpawnDeferral(session.cacheKey, {
    reason: 'workspace_slept',
    resume: () => {
      session.restartReplacementPtyId = ptyId
      session.wokenFromSleep = true
      consumeRestartReplacement(session)
      session.pane.terminal.focus()
    }
  })
}

/** Spawns the armed replacement, unless the pane closed or another flow already rebound it. */
export function consumeRestartReplacement(session: RestartReplacementOnShowSession): void {
  const ptyId: string | null = session.restartReplacementPtyId ?? null
  if (!ptyId) {
    return
  }
  session.restartReplacementPtyId = null
  clearPaneSpawnDeferral(session.cacheKey)
  const currentPtyId = session.transport.getPtyId()
  const storedPtyId =
    useAppStore.getState().terminalLayoutsByTabId[session.deps.tabId]?.ptyIdsByLeafId?.[
      session.pane.leafId
    ]
  if (
    session.disposed ||
    session.deps.paneTransportsRef.current.get(session.pane.id) !== session.transport ||
    (currentPtyId !== null && currentPtyId !== ptyId) ||
    (storedPtyId !== undefined && storedPtyId !== ptyId)
  ) {
    return
  }
  // The exit ended the pane's tracker for good.
  installPaneAgentCompletion(session)
  void session.spawnColdRestoreAgentResume()
}
