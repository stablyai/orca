// Of every item open, from Activity, a chip or a panel, only the newest brings its chat forward.
type ItemChatOpen = { cancel: () => void }

let itemOpen = 0
let itemChatOpen: ItemChatOpen | null = null

/** Supersedes any item open in flight. `restoring`: one was still bringing its chat forward. */
export function beginItemOpen(): { current: () => boolean; restoring: boolean } {
  const restoring = itemChatOpen !== null
  itemChatOpen?.cancel()
  itemChatOpen = null
  const mine = ++itemOpen
  return { current: () => mine === itemOpen, restoring }
}

/** The user went to another item or back to the list: the chat still opening stays where it is. */
export function supersedeItemOpen(): void {
  beginItemOpen()
}

/** Lets a newer item open cancel `opening` until the returned function runs. */
export function trackItemChatOpen(opening: ItemChatOpen): () => void {
  itemChatOpen = opening
  return () => {
    if (itemChatOpen === opening) {
      itemChatOpen = null
    }
  }
}
