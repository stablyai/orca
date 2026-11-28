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
// Only an explicit give-back hands a pane its startup again; an evicted view is not one.
const givenBackPaneKeys = new Set<string>()

function trim(keys: {
  size: number
  keys(): Iterable<string>
  delete(key: string): boolean
}): void {
  for (const oldest of keys.keys()) {
    if (keys.size <= MAX_PANES) {
      break
    }
    keys.delete(oldest)
  }
}

/** Main starts this pane: its own spawn and startup paste must not run. */
export function noteMainStartsPane(paneKey: string, view: MainStartedPaneView): void {
  givenBackPaneKeys.delete(paneKey)
  viewsByPaneKey.delete(paneKey)
  viewsByPaneKey.set(paneKey, view)
  trim(viewsByPaneKey)
}

/** The pane attaches to a terminal this start never ran: nothing of it applies. */
export function forgetMainStartedPane(paneKey: string): void {
  viewsByPaneKey.delete(paneKey)
}

/** Main declined: the pane starts its own terminal, with its startup, as before. */
export function giveBackMainStartedPane(paneKey: string): void {
  viewsByPaneKey.delete(paneKey)
  givenBackPaneKeys.add(paneKey)
  trim(givenBackPaneKeys)
}

/** Once, when the waiting pane learns main gave its start back. */
export function takeMainGaveBackPane(paneKey: string): boolean {
  return givenBackPaneKeys.delete(paneKey)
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
  givenBackPaneKeys.clear()
}
