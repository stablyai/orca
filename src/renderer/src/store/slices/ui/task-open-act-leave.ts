import type { StoreApi } from 'zustand'
import type { AppState } from '../../types'

/**
 * Leaving Tasks ends its entry and its item open, even ones the page never mounted to spend, so a
 * later show without a user act reads passively (E9). Call once from the store's state creator.
 */
export function installTaskOpenActLeaveSpend(
  api: Pick<StoreApi<AppState>, 'setState' | 'subscribe'>
): void {
  api.subscribe((state, previous) => {
    if (previous.activeView !== 'tasks' || state.activeView === 'tasks') {
      return
    }
    const itemAct = state.taskPageData.openGitHubOpenAct?.act ?? 0
    const spend: Partial<AppState> = {}
    if (state.taskOpenAct.nonce > state.consumedTaskOpenActNonce) {
      spend.consumedTaskOpenActNonce = state.taskOpenAct.nonce
    }
    if (itemAct > state.consumedGitHubOpenAct) {
      spend.consumedGitHubOpenAct = itemAct
    }
    if (Object.keys(spend).length > 0) {
      api.setState(spend)
    }
  })
}
