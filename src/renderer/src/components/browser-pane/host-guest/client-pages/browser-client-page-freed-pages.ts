// Pages this window handed to Memory Saver; their guest loss is a free, not a failure.
const discards = new Map<string, { pending: boolean }>()

export function beginBrowserClientPageDiscard(browserPageId: string): (freed: boolean) => void {
  const discard = { pending: true }
  discards.set(browserPageId, discard)
  return (freed) => {
    if (discards.get(browserPageId) === discard) {
      if (freed) {
        discard.pending = false
      } else {
        discards.delete(browserPageId)
      }
    }
  }
}

export function isBrowserClientPageFreed(browserPageId: string): boolean {
  return discards.get(browserPageId)?.pending === false
}

export function isBrowserClientPageDiscardPending(browserPageId: string): boolean {
  return discards.get(browserPageId)?.pending === true
}

export function noteBrowserClientPageMounted(browserPageId: string): void {
  discards.delete(browserPageId)
}
