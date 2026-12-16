const listeners = new Set<() => void>()
let open = false

function set(next: boolean): void {
  if (open !== next) {
    open = next
    for (const listener of listeners) {
      listener()
    }
  }
}

export const openBotFollowUpsChangeDialog = (): void => set(true)
export const closeBotFollowUpsChangeDialog = (): void => set(false)
export const isBotFollowUpsChangeDialogOpen = (): boolean => open

export function subscribeBotFollowUpsChangeDialog(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
