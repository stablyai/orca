import type { ChunkedStoreApi } from '../../create-chunked-store'
import type { AppState } from '../../types'

/**
 * Leaving Tasks ends its entry and its item open, even ones the page never mounted to spend, so a
 * later show without a user act reads passively (E9). Call once from the store's state creator.
 */
export function installTaskOpenActLeaveSpend(
  api: Pick<ChunkedStoreApi<AppState>, 'setState' | 'subscribeKeys'>
): void {
  api.subscribeKeys(['activeView'], (state, previous) => {
    // A wake from Tasks is always a leave, even if an earlier observer has already returned there.
    if (previous.activeView !== 'tasks') {
      return
    }
    // Spend only what was held on leaving: that return may have made a new entry, and a reset clears it.
    const nonce = Math.min(previous.taskOpenAct.nonce, state.taskOpenAct.nonce)
    const itemAct = previous.taskPageData.openGitHubOpenAct?.act ?? 0
    const spend: Partial<AppState> = {}
    if (nonce > state.consumedTaskOpenActNonce) {
      spend.consumedTaskOpenActNonce = nonce
    }
    if (itemAct > state.consumedGitHubOpenAct) {
      spend.consumedGitHubOpenAct = itemAct
    }
    if (Object.keys(spend).length > 0) {
      api.setState(spend)
    }
  })
}
