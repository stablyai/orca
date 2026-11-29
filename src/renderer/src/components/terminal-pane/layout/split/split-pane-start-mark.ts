// A drawn-ahead split pane's `starting` mark: its connect waits for main's start instead of spawning.
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import type { TerminalPaneStart } from '@/store/terminals/terminal-state'
import type { AppState } from '@/store/types'

type StartStore = {
  getState: () => AppState
  setState: (partial: Partial<AppState>) => void
}

export function markWindowTabStarting(
  store: StartStore,
  tabId: string,
  leafId: string
): TerminalPaneStart {
  const mark: TerminalPaneStart = { status: 'starting' }
  const starts = store.getState().terminalPaneStartsByPaneKey
  store.setState({ terminalPaneStartsByPaneKey: { ...starts, [makePaneKey(tabId, leafId)]: mark } })
  return mark
}

/** Drops the window's own mark, unless main's frame replaced it. */
export function clearWindowTabMark(
  store: StartStore,
  paneKey: string,
  mark: TerminalPaneStart
): void {
  const starts = store.getState().terminalPaneStartsByPaneKey
  if (starts[paneKey] !== mark) {
    return
  }
  const { [paneKey]: _mark, ...rest } = starts
  store.setState({ terminalPaneStartsByPaneKey: rest })
}
