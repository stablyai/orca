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
  text?: ComposerFocusText,
  signal?: AbortSignal
) => void
const revealedComposerReclaims = new Map<
  string,
  { reclaim: ComposerReclaim; root: HTMLElement | null }
>()
const revealedFloatingComposerReclaims = new Map(revealedComposerReclaims)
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
  const floating = root?.closest('[data-floating-terminal-panel]') != null
  if (floating) {
    revealedFloatingComposerReclaims.set(tabId, destination)
  }
  if (pendingFocusRequest?.tabId === tabId) {
    pendingFocusRequest.deliver()
  }
  return () => {
    if (revealedComposerReclaims.get(tabId) === destination) {
      revealedComposerReclaims.delete(tabId)
    }
    if (floating && revealedFloatingComposerReclaims.get(tabId) === destination) {
      revealedFloatingComposerReclaims.delete(tabId)
    }
  }
}

/** Keep a new-chat action's focus intent through source dismissal, destination claim, or expiry. */
export function captureNativeChatComposerFocusIntent(
  signal?: AbortSignal,
  options?: { floating?: boolean }
): NativeChatComposerFocusIntent {
  if (signal?.aborted) {
    return { request: () => undefined, cancel: () => undefined }
  }
  focusRequestGeneration += 1
  pendingFocusRequest?.cancel()
  if (typeof document === 'undefined') {
    return { request: () => undefined, cancel: () => undefined }
  }
  const sourceOverlays = getOverlayFocusSources()
  const destinations = options?.floating
    ? revealedFloatingComposerReclaims
    : revealedComposerReclaims
  const cancel = (): void => {
    if (pendingFocusRequest !== pending) {
      return
    }
    pendingFocusRequest = null
    clearTimeout(timeout)
    unsubscribe()
    signal?.removeEventListener('abort', cancel)
    document.removeEventListener('pointerdown', cancel, true)
    document.removeEventListener('keydown', cancelForNavigation, true)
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
    const destination = pending.tabId ? destinations.get(pending.tabId) : undefined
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
      if (!signal?.aborted) {
        destination.reclaim(false, sources, pending.text, signal)
      }
    }
  }
  const pending: PendingComposerFocusRequest = { tabId: null, cancel, deliver }
  const unsubscribe = subscribeOverlayFocusChanges(deliver)
  const timeout = setTimeout(cancel, PENDING_FOCUS_MS)
  pendingFocusRequest = pending
  signal?.addEventListener('abort', cancel, { once: true })
  if (!signal) {
    document.addEventListener('pointerdown', cancel, true)
    document.addEventListener('keydown', cancelForNavigation, true)
  }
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
  const text: ComposerFocusText | undefined =
    options.append !== undefined
      ? { append: options.append }
      : options.revealDraft
        ? { revealDraft: true }
        : undefined
  captureNativeChatComposerFocusIntent().request(tabId, text)
}
