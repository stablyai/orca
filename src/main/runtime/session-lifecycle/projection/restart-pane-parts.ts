import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { AutomaticSwitchTerminalPane } from '../../../providers/accounts/automatic-switch-adapter'
import type { PaneRestartWorker } from '../../terminal/lifecycle/pane-restart-worker'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { PaneRestartSession } from './restart-agent-pane-types'

export function paneRestartWorker(
  session: PaneRestartSession,
  pty: RuntimePtyWorktreeRecord,
  ownPaneKey: string,
  capturePaneRestartWorker: (pane: AutomaticSwitchTerminalPane) => PaneRestartWorker
): PaneRestartWorker | undefined {
  const manual = session.manualMove
  const { providerSession } = session
  return session.alreadyAtRest
    ? (session.worker ??
        capturePaneRestartWorker({
          pty,
          paneKey: ownPaneKey,
          agent: session.agent,
          session: providerSession
        }))
    : manual
      ? session.worker
      : undefined
}

export function paneTerminalTab(
  tabs: RuntimeMobileSessionTabsSnapshot | undefined,
  tabId: string,
  leafId: string
) {
  return tabs?.tabs.find(
    (tab) => tab.type === 'terminal' && tab.parentTabId === tabId && tab.leafId === leafId
  )
}

export function paneRestartCreateGuard(
  manual: PaneRestartSession['manualMove'],
  worker: PaneRestartWorker | undefined
) {
  return () => {
    if (manual?.current() === false) {
      throw new Error('pane_restart_superseded')
    }
    worker?.assertCreate()
  }
}
