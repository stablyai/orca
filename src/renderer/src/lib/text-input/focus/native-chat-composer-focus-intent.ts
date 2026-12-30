import {
  getOverlayFocusOwners,
  getOverlayFocusSources,
  isOverlayFocusSourceDismissed,
  overlayFocusAppliesTo,
  overlayFocusContains,
  subscribeOverlayFocusChanges
} from '@/lib/overlay-interaction/overlay-focus-ownership'

const PENDING_FOCUS_MS = 1000

// `append` goes through the composer's appendText, which also leaves the caret after it.
// `revealDraft` adds nothing: the text is already in the draft, so the caret only moves after it.
export type ComposerFocusText = { append: string } | { revealDraft: true }
type ComposerReclaim = (
  onlyIfFocusUnclaimed?: boolean,
  sourceOverlays?: readonly HTMLElement[],
  text?: ComposerFocusText
) => void
const revealedComposerReclaims = new Map<
  string,
  { reclaim: ComposerReclaim; root: HTMLElement | null }
>()
type PendingComposerFocusRequest = {
  tabId: string | null
  text?: ComposerFocusText
  cancel: () => void
  deliver: () => void
}
let pendingFocusRequest: PendingComposerFocusRequest | null = null
let focusRequestGeneration = 0

export type NativeChatComposerFocusIntent = {
  request: (tabId: string, text?: ComposerFocusText) => void
  cancel: () => void
}

export function getNativeChatComposerFocusRequestGeneration(): number {
  return focusRequestGeneration
}

export function registerNativeChatComposerReclaim(
  tabId: string,
  reclaim: ComposerReclaim,
  root: HTMLElement | null
): () => void {
  const destination = { reclaim, root }
  revealedComposerReclaims.set(tabId, destination)
  if (pendingFocusRequest?.tabId === tabId) {
    pendingFocusRequest.deliver()
  }
  return () => {
    if (revealedComposerReclaims.get(tabId) === destination) {
      revealedComposerReclaims.delete(tabId)
    }
  }
}

/** Keep a new-chat action's focus intent through source dismissal, destination claim, or expiry. */
export function captureNativeChatComposerFocusIntent(): NativeChatComposerFocusIntent {
  focusRequestGeneration += 1
  pendingFocusRequest?.cancel()
  if (typeof document === 'undefined') {
    return { request: () => undefined, cancel: () => undefined }
  }
  const sourceDocument = document
  const sourceOverlays = getOverlayFocusSources()
  const cancel = (): void => {
    if (pendingFocusRequest !== pending) {
      return
    }
    pendingFocusRequest = null
    clearTimeout(timeout)
    unsubscribe()
    sourceDocument.removeEventListener('pointerdown', cancel, true)
    sourceDocument.removeEventListener('keydown', cancelForNavigation, true)
  }
  const cancelForNavigation = (event: KeyboardEvent): void => {
    if (event.key === 'Tab') {
      cancel()
    }
  }
  const deliver = (): void => {
    if (pendingFocusRequest !== pending) {
      return
    }
    const destination = pending.tabId ? revealedComposerReclaims.get(pending.tabId) : undefined
    const sources = sourceOverlays.filter(
      (owner) =>
        !destination?.root ||
        (!overlayFocusContains(owner, destination.root) &&
          overlayFocusAppliesTo(owner, destination.root))
    )
    if (
      getOverlayFocusOwners(destination?.root ?? undefined).some(
        (owner) => !sourceOverlays.includes(owner)
      )
    ) {
      cancel()
      return
    }
    if (sources.some((owner) => !isOverlayFocusSourceDismissed(owner))) {
      return
    }
    if (destination) {
      cancel()
      destination.reclaim(false, sources, pending.text)
    }
  }
  const pending: PendingComposerFocusRequest = { tabId: null, cancel, deliver }
  const unsubscribe = subscribeOverlayFocusChanges(deliver)
  const timeout = setTimeout(cancel, PENDING_FOCUS_MS)
  pendingFocusRequest = pending
  sourceDocument.addEventListener('pointerdown', cancel, true)
  sourceDocument.addEventListener('keydown', cancelForNavigation, true)
  return {
    request: (tabId, text) => {
      if (pendingFocusRequest !== pending) {
        return
      }
      pending.tabId = tabId
      pending.text = text
      deliver()
    },
    cancel
  }
}

let itemOpenSuppression: { matches: (tabId: string) => boolean } | null = null

/** While an item open brings its chat forward, that chat's activation leaves focus on the item.
 *  Returns the release, which clears only this suppression, not a newer one. */
export function suppressComposerFocusForItemOpen(matches: (tabId: string) => boolean): () => void {
  if (pendingFocusRequest?.tabId && matches(pendingFocusRequest.tabId)) {
    pendingFocusRequest.cancel()
  }
  const suppression = { matches }
  itemOpenSuppression = suppression
  return () => {
    if (itemOpenSuppression === suppression) {
      itemOpenSuppression = null
    }
  }
}

let itemChatReveal: { tabId: string } | null = null

/** The chat an item open just brought in front leaves focus on the item for this one reveal, however
 *  late its composer mounts. Leaving the item releases an unclaimed reveal. */
export function markItemChatReveal(tabId: string): () => void {
  const reveal = { tabId }
  itemChatReveal = reveal
  return () => {
    if (itemChatReveal === reveal) {
      endItemChatReveal()
    }
  }
}

export function isItemChatReveal(tabId: string): boolean {
  return itemChatReveal?.tabId === tabId || itemOpenSuppression?.matches(tabId) === true
}

/** Ends the reveal of `tabId`, or of any chat when absent. */
export function endItemChatReveal(tabId = itemChatReveal?.tabId): void {
  if (itemChatReveal && itemChatReveal.tabId === tabId) {
    itemChatReveal = null
  }
}

/** Re-clicking a chat's active tab claims its composer again, as a terminal tab refocuses xterm. */
export function requestNativeChatComposerFocus(
  tabId: string,
  options: { onlyIfFocusUnclaimed?: boolean; append?: string; revealDraft?: boolean } = {}
): void {
  if (options.onlyIfFocusUnclaimed) {
    // A rename return is one-shot, not an activation to replay after a hidden composer reveals.
    revealedComposerReclaims.get(tabId)?.reclaim(true)
    return
  }
  if (!options.revealDraft && options.append === undefined && itemOpenSuppression?.matches(tabId)) {
    return
  }
  endItemChatReveal()
  const text: ComposerFocusText | undefined =
    options.append !== undefined
      ? { append: options.append }
      : options.revealDraft
        ? { revealDraft: true }
        : undefined
  captureNativeChatComposerFocusIntent().request(tabId, text)
}
