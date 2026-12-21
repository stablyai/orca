import type { StoreApi } from 'zustand'
import type { AppState } from '../../types'

/**
 * Leaving Tasks ends its entry, even one the page never mounted to spend, so a later show
 * without a user entry reads passively (E9). Call once from the store's state creator.
 */
export function installTaskOpenActLeaveSpend(
  api: Pick<StoreApi<AppState>, 'setState' | 'subscribe'>
): void {
  api.subscribe((state, previous) => {
    if (
      previous.activeView === 'tasks' &&
      state.activeView !== 'tasks' &&
      state.taskOpenAct.nonce > state.consumedTaskOpenActNonce
    ) {
      api.setState({ consumedTaskOpenActNonce: state.taskOpenAct.nonce })
    }
  })
}
