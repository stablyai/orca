import type { AppState } from '../../types'
import { findLiveTerminalHistoryIndex } from './workspace-navigation-history'

/** Where history stands once a page closed to `view`: on what is shown there, which after Back can be ahead of the page. */
export function historyIndexAfterClosingTo(
  state: AppState,
  view: AppState['activeView'],
  rewound: number
): number {
  return view === 'terminal' ? (findLiveTerminalHistoryIndex(state) ?? rewound) : rewound
}
