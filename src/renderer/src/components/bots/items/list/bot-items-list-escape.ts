// What Escape on the Items list clears. While the search bar is open (even with an empty query), Escape
// closes search, so the last viewed mark stays; only a plain Escape on the unfiltered list clears it.
export function handleBotItemsListEscape(
  event: { key: string; defaultPrevented: boolean },
  searchOpen: boolean,
  clear: { selected: () => void; lastViewed?: () => void }
): void {
  if (event.key !== 'Escape' || event.defaultPrevented) {
    return
  }
  clear.selected()
  if (!searchOpen) {
    clear.lastViewed?.()
  }
}
