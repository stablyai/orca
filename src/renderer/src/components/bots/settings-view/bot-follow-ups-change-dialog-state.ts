import { createListenerSet } from '../../../../../shared/collections/listener-set'

const listeners = createListenerSet()
let open = false

function set(next: boolean): void {
  if (open !== next) {
    open = next
    listeners.notify()
  }
}

export const openBotFollowUpsChangeDialog = (): void => set(true)
export const closeBotFollowUpsChangeDialog = (): void => set(false)
export const isBotFollowUpsChangeDialogOpen = (): boolean => open

export const subscribeBotFollowUpsChangeDialog = listeners.subscribe
