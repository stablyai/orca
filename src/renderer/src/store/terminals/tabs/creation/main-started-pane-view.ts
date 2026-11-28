// Layout-owner build: view facts of a start main runs, by pane key, for the pane that attaches to it.
import type { SleepingAgentLaunchConfig } from '../../../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'

export type MainStartedPaneView = {
  initialAgentStatus?: { agent: TuiAgent; prompt: string }
  launchConfig?: SleepingAgentLaunchConfig
  launchToken?: string
}

const MAX_PANES = 64
const viewsByPaneKey = new Map<string, MainStartedPaneView>()

/** Main starts this pane: its own spawn and startup paste must not run. */
export function noteMainStartsPane(paneKey: string, view: MainStartedPaneView): void {
  viewsByPaneKey.delete(paneKey)
  viewsByPaneKey.set(paneKey, view)
  for (const oldest of viewsByPaneKey.keys()) {
    if (viewsByPaneKey.size <= MAX_PANES) {
      break
    }
    viewsByPaneKey.delete(oldest)
  }
}

/** Main gave the start back, or the pane attaches to a terminal this start never ran. */
export function forgetMainStartedPane(paneKey: string): void {
  viewsByPaneKey.delete(paneKey)
}

/** The tab closed: none of its panes will attach. */
export function forgetMainStartedPanesForTab(tabId: string): void {
  for (const paneKey of viewsByPaneKey.keys()) {
    if (paneKey.startsWith(`${tabId}:`)) {
      viewsByPaneKey.delete(paneKey)
    }
  }
}

export function peekMainStartedPaneView(paneKey: string): MainStartedPaneView | undefined {
  return viewsByPaneKey.get(paneKey)
}

/** Once, when the pane attaches to main's terminal. */
export function takeMainStartedPaneView(paneKey: string): MainStartedPaneView | undefined {
  const view = viewsByPaneKey.get(paneKey)
  viewsByPaneKey.delete(paneKey)
  return view
}

export function resetMainStartedPaneViewsForTests(): void {
  viewsByPaneKey.clear()
}
